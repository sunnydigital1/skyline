/**
 * Jira access for the City Planner's actions.
 *
 * Every call runs as the person chatting with the agent (asUser), so the agent only ever sees
 * issues that person can already see in Jira.
 */
import api, { route } from '@forge/api'
import { ISSUE_FIELDS } from '../../static/skyline/src/model.js'
import { devFieldId } from '../../static/skyline/src/devinfo.js'

async function call(path, options = {}) {
  const res = await api.asUser().requestJira(path, {
    ...options,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(options.headers || {}) },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    const err = new Error(`Jira returned ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`)
    err.status = res.status
    throw err
  }
  return res.status === 204 ? null : res.json()
}

/** The site's address, for links back to issues. */
export async function siteUrl() {
  const info = await call(route`/rest/api/3/serverInfo`)
  return (info.baseUrl || '').replace(/\/$/, '')
}

/** Projects the person can see (first 50). */
export async function listProjects() {
  const body = await call(route`/rest/api/3/project/search?maxResults=50&orderBy=name`)
  return (body.values || []).map((p) => ({ key: p.key, name: p.name }))
}

export async function getProject(key) {
  const p = await call(route`/rest/api/3/project/${key}`)
  return { key: p.key, name: p.name }
}

/** Issues matching a JQL query, paged through the enhanced search API. */
export async function search(jql, { fields = ISSUE_FIELDS, limit = 1000 } = {}) {
  const all = []
  let nextPageToken
  do {
    const body = await call(route`/rest/api/3/search/jql`, {
      method: 'POST',
      body: JSON.stringify({ jql, fields, maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) }),
    })
    all.push(...(body.issues || []))
    nextPageToken = body.nextPageToken
  } while (nextPageToken && all.length < limit)
  return all
}

/** Status id -> category key ('new' | 'indeterminate' | 'done'). */
export async function statusCategories() {
  const statuses = await call(route`/rest/api/3/status`)
  return new Map(statuses.map((s) => [String(s.id), s.statusCategory?.key]))
}

/**
 * Status changes for a set of issues, with who made them.
 * Returns [{ key, at, fromId, toId, fromName, toName, by }], oldest first.
 */
export async function statusChanges(issues) {
  const keyOf = new Map(issues.map((i) => [String(i.id), i.key]))
  const out = []
  for (let i = 0; i < issues.length; i += 1000) {
    const batch = issues.slice(i, i + 1000).map((x) => x.key)
    let nextPageToken
    do {
      const body = await call(route`/rest/api/3/changelog/bulkfetch`, {
        method: 'POST',
        body: JSON.stringify({ issueIdsOrKeys: batch, fieldIds: ['status'], maxResults: 10000, ...(nextPageToken ? { nextPageToken } : {}) }),
      })
      for (const log of body.issueChangeLogs || []) {
        const key = keyOf.get(String(log.issueId)) || log.issueId
        for (const h of log.changeHistories || []) {
          for (const item of h.items || []) {
            if (item.fieldId !== 'status' && item.field !== 'status') continue
            out.push({
              key,
              at: Number(h.created) || Date.parse(h.created),
              fromId: item.from,
              toId: item.to,
              fromName: item.fromString,
              toName: item.toString,
              by: h.author?.displayName || 'Someone',
            })
          }
        }
      }
      nextPageToken = body.nextPageToken
    } while (nextPageToken)
  }
  return out.sort((a, b) => a.at - b.at)
}

/** Jira's Development field value for each key: Map<key, value>. Empty if the field isn't there. */
export async function devSummaries(keys) {
  const out = new Map()
  if (!keys.length) return out
  const fieldId = devFieldId(await call(route`/rest/api/3/field`))
  if (!fieldId) return out
  for (const issue of await search(`key in (${keys.join(',')})`, { fields: [fieldId] })) out.set(issue.key, issue.fields?.[fieldId])
  return out
}

/** Adds a plain-text comment to an issue, as the person chatting. */
export async function addComment(issueKey, text) {
  const body = {
    body: {
      type: 'doc',
      version: 1,
      content: text
        .split(/\n{2,}/)
        .map((para) => ({ type: 'paragraph', content: [{ type: 'text', text: para.replace(/\n/g, ' ') }] })),
    },
  }
  return call(route`/rest/api/3/issue/${issueKey}/comment`, { method: 'POST', body: JSON.stringify(body) })
}
