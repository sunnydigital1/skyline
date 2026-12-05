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
  if (path === '/rest/api/3/search/jql') return json({ issues: matchJql(body.jql) })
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

export const asUser = () => ({ requestJira })
export default { asUser }
