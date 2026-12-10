/**
 * Jira data access for Skyline.
 *
 * All calls go through `requestJira` from @forge/bridge, which runs the request as the signed-in
 * user. That means Skyline only ever sees issues the viewer is already allowed to see.
 */
import { requestJira, requestTeamworkGraph } from '@forge/bridge'
import { deliveryRequests, readBatch, devFieldId, applyFallback } from './devinfo.js'
import { ISSUE_FIELDS } from './model.js'

export { ISSUE_FIELDS }

/** Calls a Jira REST endpoint and returns parsed JSON, throwing a readable error on failure. */
async function jiraJson(path, options = {}) {
  const res = await requestJira(path, {
    ...options,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(options.headers || {}) },
  })
  const text = await res.text()
  const body = text ? JSON.parse(text) : null
  if (!res.ok) {
    const detail = body?.errorMessages?.join(' ') || JSON.stringify(body?.errors || body) || res.statusText
    throw new Error(`Jira ${res.status}: ${detail}`)
  }
  return body
}

/** The real Jira client used inside Forge. */
export const jiraClient = {
  json: jiraJson,

  /** Project name, id and the issue types it offers. */
  async project(projectKey) {
    return jiraJson(`/rest/api/3/project/${encodeURIComponent(projectKey)}`)
  },

  /**
   * Every issue in the project (up to `limit`), using the enhanced JQL search endpoint,
   * which pages with `nextPageToken`.
   */
  async issues(projectKey, limit = 1000) {
    const all = []
    let nextPageToken
    do {
      const body = await jiraJson('/rest/api/3/search/jql', {
        method: 'POST',
        body: JSON.stringify({
          jql: `project = "${projectKey}" ORDER BY created ASC`,
          fields: ISSUE_FIELDS,
          maxResults: 100,
          ...(nextPageToken ? { nextPageToken } : {}),
        }),
      })
      all.push(...(body.issues || []))
      nextPageToken = body.nextPageToken
    } while (nextPageToken && all.length < limit)
    return all
  },

  /** Status id -> status category key ('new' | 'indeterminate' | 'done'), for reading changelogs. */
  async statusCategories() {
    const statuses = await jiraJson('/rest/api/3/status')
    const map = new Map(statuses.map((st) => [String(st.id), st.statusCategory?.key]))
    return (id) => map.get(String(id))
  },

  /**
   * Status changes for many issues at once (bulk changelog API, up to 1000 issues per call).
   * Returns Map<issueKey, [{ at, fromId, toId }]>, oldest first.
   */
  async statusChangelogs(issues) {
    const keyOf = new Map(issues.map((i) => [String(i.id), i.key]))
    const out = new Map()
    for (let i = 0; i < issues.length; i += 1000) {
      const batch = issues.slice(i, i + 1000).map((x) => x.key)
      let nextPageToken
      do {
        const body = await jiraJson('/rest/api/3/changelog/bulkfetch', {
          method: 'POST',
          body: JSON.stringify({ issueIdsOrKeys: batch, fieldIds: ['status'], maxResults: 10000, ...(nextPageToken ? { nextPageToken } : {}) }),
        })
        for (const log of body.issueChangeLogs || []) {
          const key = keyOf.get(String(log.issueId)) || log.issueKey || log.issueId
          const list = out.get(key) || []
          for (const h of log.changeHistories || []) {
            for (const item of h.items || []) {
              if (item.fieldId !== 'status' && item.field !== 'status') continue
              list.push({ at: Number(h.created) || Date.parse(h.created), fromId: item.from, toId: item.to })
            }
          }
          out.set(key, list)
        }
        nextPageToken = body.nextPageToken
      } while (nextPageToken)
    }
    for (const list of out.values()) list.sort((a, b) => a.at - b.at)
    return out
  },

  /**
   * Pull requests and deployments linked to each issue, from the Teamwork Graph (runs as the
   * person viewing). Returns { byKey: Map<key, {pullRequests, deployments}>, ok, notes }.
   * A call that comes back with errors, or no data at all, is reported in notes rather than
   * treated as "no code", because the Teamwork Graph returns empty results when it can't read.
   */
  async delivery(floors, cloudId) {
    const byKey = new Map()
    const notes = []
    const missing = new Map()
    const missAll = (keys) => keys.forEach((k) => missing.set(k, new Set(['p', 'd'])))
    if (!floors.length) return { byKey, ok: true, unknown: [], fallback: [], notes }
    if (!cloudId) missAll(floors.map((f) => f.key))
    else {
      await Promise.all(
        deliveryRequests(cloudId, floors).map(async (r) => {
          try {
            const out = readBatch(r, await requestTeamworkGraph(r.query, r.variables))
            for (const [k, v] of out.byKey) byKey.set(k, v)
            for (const [k, parts] of out.missing) missing.set(k, new Set([...(missing.get(k) || []), ...parts]))
            notes.push(...out.errors)
          } catch (err) {
            missAll(r.keys)
            notes.push(err.message)
          }
        }),
      )
    }
    // Fill what the graph couldn't read from Jira's Development summary (less detail, same states).
    const values = new Map()
    if (missing.size) {
      try {
        const fieldId = devFieldId(await jiraJson('/rest/api/3/field'))
        const keys = [...missing.keys()]
        for (let i = 0; fieldId && i < keys.length; i += 100) {
          const body = await jiraJson('/rest/api/3/search/jql', {
            method: 'POST',
            body: JSON.stringify({ jql: `key in (${keys.slice(i, i + 100).join(',')})`, fields: [fieldId], maxResults: 100 }),
          })
          for (const issue of body.issues || []) values.set(issue.key, issue.fields?.[fieldId])
        }
      } catch (err) {
        notes.push(`Jira development summary: ${err.message}`)
      }
    }
    const { fallback, unknown } = applyFallback(byKey, missing, values)
    return { byKey, ok: unknown.length < floors.length, unknown, fallback, notes }
  },

  /**
   * A cheap "has anything changed?" check for live updates: the most recently updated issue
   * plus the issue count (which catches deletions). Two tiny requests instead of a full reload.
   */
  async fingerprint(projectKey) {
    const jql = `project = "${projectKey}"`
    const [latest, count] = await Promise.all([
      jiraJson('/rest/api/3/search/jql', {
        method: 'POST',
        body: JSON.stringify({ jql: `${jql} ORDER BY updated DESC`, fields: ['updated'], maxResults: 1 }),
      }),
      jiraJson('/rest/api/3/search/approximate-count', { method: 'POST', body: JSON.stringify({ jql }) }).catch(() => null),
    ])
    const top = latest.issues?.[0]
    return `${top?.key || ''}|${top?.fields?.updated || ''}|${count?.count ?? ''}`
  },
}
