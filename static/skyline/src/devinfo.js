/**
 * Delivery status from Atlassian's Teamwork Graph: the pull requests and deployments linked to
 * each issue (from GitHub, Bitbucket or GitLab connected to Jira).
 *
 * Shared by the city (browser, via @forge/bridge) and the City Planner (backend, via @forge/api),
 * so both always agree. This file only builds queries and reads results; the caller sends them.
 *
 * Teamwork Graph rules this follows (Preview API):
 *   - operation names must look like "<company>_<operation>" (here: skyline_deliveryStatus)
 *   - curated queries return at most 25 results per field
 *   - a call can "succeed" with errors, and missing permissions return empty results, so the
 *     caller treats a call as good only when it has data and no errors
 */

export const OPERATION = 'skyline_deliveryStatus'
const BATCH = 10 // issues per request (two fields each)

/** Teamwork Graph id for a Jira issue. */
export const issueAri = (cloudId, issueId) => `ari:cloud:jira:${cloudId}:issue/${issueId}`

/** Splits issues into batches and builds one GraphQL request per batch. */
export function deliveryRequests(cloudId, issues) {
  const requests = []
  for (let start = 0; start < issues.length; start += BATCH) {
    const batch = issues.slice(start, start + BATCH)
    const vars = batch.map((_, i) => `$i${i}: ID!`).join(', ')
    const fields = batch
      .map(
        (_, i) => `
  p${i}: jiraWorkItemLinkedExternalPullRequests(id: $i${i}, first: 25) {
    edges { node { __typename ... on ExternalPullRequest { id title status url displayId lastUpdatedAt } } }
  }
  d${i}: jiraWorkItemLinkedExternalDeployments(id: $i${i}, first: 25) {
    edges { node { __typename ... on ExternalDeployment { id displayName state url lastUpdatedAt environment { displayName type } } } }
  }`,
      )
      .join('')
    requests.push({
      keys: batch.map((x) => x.key),
      query: `query ${OPERATION}(${vars}) {${fields}\n}`,
      variables: Object.fromEntries(batch.map((x, i) => [`i${i}`, issueAri(cloudId, x.id)])),
    })
  }
  return requests
}

const nodes = (field) => (field?.edges || []).map((e) => e?.node).filter(Boolean)

/** Reads one batch's response into Map<issueKey, { pullRequests, deployments }>. */
export function readDelivery(request, data) {
  const out = new Map()
  request.keys.forEach((key, i) => {
    const pullRequests = nodes(data?.[`p${i}`])
      .filter((n) => !n.__typename || n.__typename === 'ExternalPullRequest')
      .map((n) => ({ id: n.id, number: n.displayId || '', title: n.title || '', status: n.status || 'UNKNOWN', url: n.url || '', updated: n.lastUpdatedAt || '' }))
    const deployments = nodes(data?.[`d${i}`])
      .filter((n) => !n.__typename || n.__typename === 'ExternalDeployment')
      .map((n) => ({
        id: n.id,
        name: n.displayName || '',
        state: n.state || 'UNKNOWN',
        environment: n.environment?.displayName || '',
        environmentType: (n.environment?.type || '').toUpperCase(),
        url: n.url || '',
        updated: n.lastUpdatedAt || '',
      }))
    out.set(key, { pullRequests, deployments })
  })
  return out
}

/**
 * Reads one batch's full GraphQL answer, tolerating partial failures.
 * Each issue has two parts: pull requests (field "p<n>") and deployments ("d<n>"). An error whose
 * path starts at one of those fields only marks that part as missing; an error with no path, or
 * no data at all, marks every part of the batch as missing.
 * Returns { byKey, missing: Map<key, Set<'p'|'d'>>, errors: [messages] }.
 */
export function readBatch(request, body) {
  const errors = body?.errors || []
  const messages = errors.map((e) => e?.message || 'Teamwork Graph error')
  const missing = new Map()
  const miss = (key, part) => {
    if (!missing.has(key)) missing.set(key, new Set())
    missing.get(key).add(part)
  }
  const data = body?.data
  let wholeBatch = !data
  for (const e of errors) {
    const m = /^([pd])(\d+)$/.exec(Array.isArray(e?.path) ? String(e.path[0] ?? '') : '')
    if (m && request.keys[Number(m[2])]) miss(request.keys[Number(m[2])], m[1])
    else wholeBatch = true
  }
  if (wholeBatch) {
    for (const k of request.keys) ['p', 'd'].forEach((part) => miss(k, part))
    return { byKey: new Map(), missing, errors: messages.length ? messages : ['No data returned'] }
  }
  return { byKey: readDelivery(request, data), missing, errors: messages }
}

/**
 * Fills the parts the graph couldn't read from Jira's Development field values (Map<key, value>).
 * Parts the graph did read are kept, so pull request titles and links survive.
 * Returns { fallback: keys that used the Development summary, unknown: keys still unreadable }.
 */
export function applyFallback(byKey, missing, values) {
  const fallback = []
  const unknown = []
  for (const [key, parts] of missing) {
    const dev = readDevSummary(values?.get(key))
    if (!dev) {
      byKey.delete(key)
      unknown.push(key)
      continue
    }
    const graph = byKey.get(key) || { pullRequests: [], deployments: [] }
    byKey.set(key, {
      pullRequests: parts.has('p') ? dev.pullRequests : graph.pullRequests,
      deployments: parts.has('d') ? dev.deployments : graph.deployments,
      via: 'jira-dev-summary',
    })
    fallback.push(key)
  }
  return { fallback, unknown }
}

/* ---------- Fallback: Jira's own Development summary ---------- */

/**
 * When the Teamwork Graph can't fill in an issue, Skyline falls back to Jira's Development field
 * (the summary behind the Development panel on an issue). It has less detail: the overall pull
 * request state and the environments deployed to, without titles or links.
 */
export const DEV_FIELD_TYPE = 'com.atlassian.jira.plugins.jira-development-integration-plugin:devsummarycf'

/** The Development field's id from /rest/api/3/field, or null. */
export const devFieldId = (fields) => (fields || []).find((f) => f?.schema?.custom === DEV_FIELD_TYPE)?.id || null

/**
 * Reads one Development field value into { pullRequests, deployments, via }, or null when it says
 * nothing. The value looks like "{pullrequest={...}, json={"cachedValue":{"summary":{...}}}}".
 */
export function readDevSummary(value) {
  if (!value) return null
  let json = value
  if (typeof value === 'string') {
    const at = value.indexOf('json=')
    if (at < 0) return null
    try {
      json = JSON.parse(value.slice(at + 5, value.lastIndexOf('}')))
    } catch {
      return null
    }
  }
  const summary = json?.cachedValue?.summary
  if (!summary) return null
  const pr = summary.pullrequest?.overall
  const dep = summary['deployment-environment']?.overall
  const pullRequests =
    pr && pr.count > 0 ? [{ id: 'jira-dev-summary', number: '', title: '', status: String(pr.state || (pr.open ? 'OPEN' : 'UNKNOWN')).toUpperCase(), url: '', updated: pr.lastUpdated || '' }] : []
  const deployments =
    dep && dep.count > 0
      ? (dep.topEnvironments || []).map((e) => ({
          id: 'jira-dev-summary',
          name: '',
          state: dep.successfulCount > 0 ? 'SUCCESSFUL' : 'UNKNOWN',
          environment: e.title || '',
          environmentType: String(e.type || '').toUpperCase(),
          url: '',
          updated: dep.lastUpdated || '',
        }))
      : []
  return { pullRequests, deployments, via: 'jira-dev-summary' }
}

/** True when a deployment counts as "live": a successful production deployment. */
const isLive = (d) => d.state === 'SUCCESSFUL' && (d.environmentType === 'PRODUCTION' || /prod/i.test(d.environment))

/**
 * One status per issue:
 *   'live'   - its code reached production
 *   'open'   - it has an open (or draft) pull request
 *   'merged' - its pull request is merged but hasn't reached production yet
 *   'none'   - no code linked
 */
export function codeStatus(dev) {
  if (!dev) return 'none'
  if (dev.deployments.some(isLive)) return 'live'
  if (dev.pullRequests.some((p) => p.status === 'OPEN' || p.status === 'DRAFT')) return 'open'
  if (dev.pullRequests.some((p) => p.status === 'MERGED')) return 'merged'
  return 'none'
}

export const CODE_LABEL = { open: 'Pull request open', merged: 'Merged, not live yet', live: 'Live in production', none: '' }

/**
 * Adds delivery status to a city from buildCity: floor.code / floor.codeDetail, per-building and
 * total counts, and the two mismatches worth flagging:
 *   doneNotLive  - Done in Jira, but its code isn't in production (PR still open, or merged only)
 *   liveNotDone  - its code is in production, but the issue isn't Done in Jira
 */
export function attachDelivery(city, devByKey) {
  const zero = () => ({ open: 0, merged: 0, live: 0, doneNotLive: 0, liveNotDone: 0 })
  const totals = zero()
  for (const b of city.buildings) {
    b.code = zero()
    for (const f of b.floors) {
      const dev = devByKey.get(f.key)
      f.code = codeStatus(dev)
      f.codeDetail = dev ? summarizeCode(dev) : null
      f.doneNotLive = f.state === 'done' && (f.code === 'open' || f.code === 'merged')
      f.liveNotDone = f.code === 'live' && f.state !== 'done'
      for (const k of ['open', 'merged', 'live']) if (f.code === k) b.code[k]++
      if (f.doneNotLive) b.code.doneNotLive++
      if (f.liveNotDone) b.code.liveNotDone++
    }
    for (const k of Object.keys(totals)) totals[k] += b.code[k]
  }
  city.totals.code = totals
  city.delivery = true
  return city
}

/** The most useful single pull request / deployment to show for an issue. */
function summarizeCode(dev) {
  const rank = { OPEN: 0, DRAFT: 1, MERGED: 2, DECLINED: 3, UNKNOWN: 4 }
  const pr = [...dev.pullRequests].sort((a, b) => (rank[a.status] ?? 5) - (rank[b.status] ?? 5))[0] || null
  const live = dev.deployments.find(isLive) || null
  const latest = [...dev.deployments].sort((a, b) => String(b.updated).localeCompare(String(a.updated)))[0] || null
  return { pullRequest: pr, deployment: live || latest, pullRequests: dev.pullRequests.length, deployments: dev.deployments.length }
}

/** A short human label for a floor's code, e.g. "PR #12 open" or "Live in production". */
export function codeText(f) {
  if (!f.code || f.code === 'none') return ''
  const pr = f.codeDetail?.pullRequest
  const num = pr?.number ? ` #${String(pr.number).replace(/^#/, '')}` : ''
  if (f.code === 'open') return `PR${num} open`
  if (f.code === 'merged') return `PR${num} merged, not live yet`
  return 'Live in production'
}
