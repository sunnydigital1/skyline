/**
 * A stand-in for @forge/api backed by Skyline's sample project, so the City Planner's actions
 * can be tested without Atlassian. Only the endpoints the actions use are implemented.
 */
globalThis.window = globalThis.window || {}
const { createMockClient } = await import('../static/skyline/src/mock.js')
const client = createMockClient()
const issues = await client.issues('PAY')
issues.forEach((i) => (i.id = i.id || i.key))
const changes = await client.statusChangelogs(issues)
const NAMES = { 1: 'To Do', 3: 'In Progress', 4: 'In Review', 10001: 'Done' }
// Make the history realistic: review work went through "In Review", one finished issue passed
// through review first, and epics were moved to In Progress (which must not count as work).
for (const i of issues) {
  const list = changes.get(i.key) || []
  if (i.fields.status.name === 'In Review' && list.length) list[list.length - 1].toId = '4'
}
const reviewedThenDone = issues.find((i) => i.fields.status.statusCategory.key === 'done' && (changes.get(i.key) || []).length === 2)
if (reviewedThenDone) {
  const [start, done] = changes.get(reviewedThenDone.key)
  changes.set(reviewedThenDone.key, [start, { at: start.at + 3600000, fromId: '3', toId: '4' }, { ...done, fromId: '4' }])
}
const firstEpic = issues.find((i) => i.fields.issuetype.hierarchyLevel === 1)
changes.set(firstEpic.key, [{ at: Date.now() - 86400000, fromId: '1', toId: '3' }])
export { reviewedThenDone, firstEpic }
export const comments = []
export { issues, changes }

export const route = (strings, ...values) => strings.reduce((out, s, i) => out + s + (i < values.length ? encodeURIComponent(values[i]) : ''), '')
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) })

function matchJql(jql) {
  const keyList = /key in \(([^)]*)\)/.exec(jql)?.[1]
  if (keyList) {
    const wanted = new Set(keyList.split(',').map((k) => k.trim()))
    return issues.filter((i) => wanted.has(i.key))
  }
  const project = /project = "([^"]+)"/.exec(jql)?.[1]
  const updated = /updated >= -(\d+)d/.exec(jql)?.[1]
  return issues.filter((i) => i.key.startsWith(`${project}-`) && (!updated || Date.parse(i.fields.updated || i.fields.created) >= Date.now() - updated * 86400000))
}

async function requestJira(path, options = {}) {
  const body = options.body ? JSON.parse(options.body) : null
  if (path === '/rest/api/3/serverInfo') return json({ baseUrl: 'https://skyline-demo.atlassian.net' })
  if (path.startsWith('/rest/api/3/project/search')) return json({ values: [{ key: 'PAY', name: 'Payments App' }, { key: 'OPS', name: 'Ops Board' }] })
  if (path === '/rest/api/3/project/PAY') return json({ key: 'PAY', name: 'Payments App' })
  if (path.startsWith('/rest/api/3/project/')) return json({ errorMessages: ['No project'] }, 404)
  if (path === '/rest/api/3/field') return json(graph.devField ? [{ id: 'customfield_10000', name: 'Development', schema: { custom: 'com.atlassian.jira.plugins.jira-development-integration-plugin:devsummarycf' } }] : [{ id: 'summary', name: 'Summary' }])
  if (path === '/rest/api/3/search/jql') {
    const found = matchJql(body.jql)
    if (!body.fields?.includes('customfield_10000')) return json({ issues: found })
    return json({ issues: await Promise.all(found.map(async (i) => ({ key: i.key, id: i.id, fields: { customfield_10000: await devSummaryValue(i) } }))) })
  }
  if (path === '/rest/api/3/status') return json(Object.entries(NAMES).map(([id, name]) => ({ id, name, statusCategory: { key: { 1: 'new', 3: 'indeterminate', 4: 'indeterminate', 10001: 'done' }[id] } })))
  if (path === '/rest/api/3/changelog/bulkfetch') {
    return json({
      issueChangeLogs: body.issueIdsOrKeys.map((key) => ({
        issueId: key,
        changeHistories: (changes.get(key) || []).map((c) => ({
          created: c.at,
          author: { displayName: 'Maya Chen' },
          items: [{ fieldId: 'status', from: c.fromId, to: c.toId, fromString: NAMES[c.fromId], toString: NAMES[c.toId] }],
        })),
      })),
    })
  }
  const comment = /^\/rest\/api\/3\/issue\/([^/]+)\/comment$/.exec(path)
  if (comment) {
    if (!issues.some((i) => i.key === comment[1])) return json({ errorMessages: ['Issue does not exist'] }, 404)
    comments.push({ key: comment[1], body: body.body })
    return json({ id: '10000' }, 201)
  }
  return json({ errorMessages: [`Not faked: ${path}`] }, 500)
}

/**
 * Teamwork Graph stand-in: answers Skyline's delivery queries from the mock client's sample pull
 * requests and deployments. graph.mode switches it to the ways the real API fails:
 *   'errors' - HTTP 200 with an errors array (e.g. "User is not permitted to query this organization")
 *   'empty'  - HTTP 200, data with every field empty and an error (rate limited)
 *   'throw'  - the call itself fails
 *   'deploysFail' - pull requests come back, but every issue's deployments fail (seen on a real site)
 *   'partial' - one issue's pull request comes back null with a path error (seen on a real site:
 *               "The field at path '/p9/edges[0]/node' was declared as a non null type...")
 */
export const graph = { mode: 'ok', calls: [], devField: true }

/** Jira's Development field value for an issue, built from the same sample pull requests and deployments. */
async function devSummaryValue(issue) {
  const { byKey } = await client.delivery([{ key: issue.key, id: issue.id }])
  const dev = byKey.get(issue.key)
  if (!dev) return '{}'
  const pr = dev.pullRequests[0]
  const summary = {}
  if (pr) summary.pullrequest = { overall: { count: dev.pullRequests.length, state: pr.status, open: pr.status === 'OPEN' || pr.status === 'DRAFT', lastUpdated: pr.updated } }
  if (dev.deployments.length) {
    summary['deployment-environment'] = {
      overall: { count: dev.deployments.length, successfulCount: dev.deployments.filter((d) => d.state === 'SUCCESSFUL').length, topEnvironments: dev.deployments.map((d) => ({ title: d.environment })) },
    }
  }
  return `{pullrequest={dataType=pullrequest, state=${pr?.status}, stateCount=1}, json=${JSON.stringify({ cachedValue: { errors: [], summary }, isStale: false })}}`
}
const keyOfId = new Map(issues.map((i) => [String(i.id), i.key]))

async function requestTeamworkGraph(query, variables = {}, operationName) {
  graph.calls.push({ operationName, count: Object.keys(variables).length })
  if (graph.mode === 'throw') throw new Error('socket hang up')
  if (graph.mode === 'errors') return json({ data: null, errors: [{ message: 'User is not permitted to query this organization' }] })
  const data = {}
  const floors = Object.entries(variables).map(([name, ari]) => ({ i: name.slice(1), key: keyOfId.get(String(ari).split('/').pop()) }))
  const { byKey } = await client.delivery(floors.filter((f) => f.key))
  for (const { i, key } of floors) {
    const dev = graph.mode === 'empty' ? null : byKey.get(key)
    data[`p${i}`] = { edges: (dev?.pullRequests || []).map((p) => ({ node: { __typename: 'ExternalPullRequest', id: p.id, displayId: p.number, title: p.title, status: p.status, url: p.url, lastUpdatedAt: p.updated } })) }
    data[`d${i}`] = {
      edges: (dev?.deployments || []).map((d) => ({
        node: { __typename: 'ExternalDeployment', id: d.id, displayName: d.name, state: d.state, url: d.url, lastUpdatedAt: d.updated, environment: { displayName: d.environment, type: d.environmentType } },
      })),
    }
  }
  if (graph.mode === 'deploysFail') {
    const errors = []
    for (const { i } of floors) {
      if (!data[`d${i}`].edges.length) continue
      data[`d${i}`] = null
      errors.push({ message: `The field at path '/d${i}/edges[0]/node' was declared as a non null type`, path: [`d${i}`, 'edges', 0, 'node'] })
    }
    return json(errors.length ? { data, errors } : { data })
  }
  if (graph.mode === 'partial') {
    const hit = floors.find((f) => f.key === graph.partialKey)
    if (hit) {
      data[`p${hit.i}`] = null
      return json({ data, errors: [{ message: `The field at path '/p${hit.i}/edges[0]/node' was declared as a non null type`, path: [`p${hit.i}`, 'edges', 0, 'node'] }] })
    }
  }
  return json(graph.mode === 'empty' ? { data, errors: [{ message: 'RATE_LIMIT_EXCEEDED' }] } : { data })
}

export const asUser = () => ({ requestJira, requestTeamworkGraph })
export default { asUser }
