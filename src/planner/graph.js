/**
 * Teamwork Graph access for the City Planner: the pull requests and deployments linked to each
 * issue. Runs as the person chatting (asUser), so it only returns what they can already see.
 *
 * The query text and result parsing live in static/skyline/src/devinfo.js, shared with the city
 * view, so the agent and the 3D city always agree about what is live.
 */
import api from '@forge/api'
import { deliveryRequests, readBatch, readDevSummary, OPERATION } from '../../static/skyline/src/devinfo.js'
import { devSummaries } from './jira.js'

const TIMEOUT_MS = 8000 // Rovo gives up on an action after about 20 seconds; leave room for Jira.
const PARALLEL = 3 // requests in flight at once (Teamwork Graph allows about 128 calls per 20s)

/** The site's cloud id, from the Rovo payload or the installation context. */
export function cloudIdOf(payload = {}, context = {}) {
  const direct = payload.context?.cloudId || payload.cloudId || context.cloudId
  if (direct) return String(direct)
  const ari = context.installContext || payload.context?.installContext || ''
  const m = /site\/([0-9a-f-]{36})/i.exec(String(ari))
  return m ? m[1] : null
}

async function send(request) {
  const res = await api.asUser().requestTeamworkGraph(request.query, request.variables, OPERATION)
  const body = typeof res?.json === 'function' ? await res.json() : res
  if (res && res.ok === false && !body?.data) throw new Error(`Teamwork Graph returned ${res.status}`)
  return body || {}
}

const withTimeout = (promise) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('Teamwork Graph took too long to answer')), TIMEOUT_MS))])

/**
 * Pull requests and deployments for the given floors ({ key, id }).
 * Returns { byKey: Map<key, { pullRequests, deployments }>, ok, unknown: [keys], notes }.
 * The Teamwork Graph answers "successfully" with empty results when it can't read, so an issue
 * counts as read only when its part of the answer came back without errors. unknown lists the
 * issues that couldn't be read; ok is false only when nothing at all could be read.
 */
export async function delivery(cloudId, floors) {
  const byKey = new Map()
  const notes = []
  const unknown = new Set()
  if (!cloudId) return { byKey, ok: false, unknown: floors.map((f) => f.key), notes: ['the site id was not available'] }
  if (!floors.length) return { byKey, ok: true, unknown: [], notes }
  const requests = deliveryRequests(cloudId, floors)
  const pending = new Set(requests)
  const run = async (r) => {
    try {
      const out = readBatch(r, await send(r))
      for (const [k, v] of out.byKey) byKey.set(k, v)
      out.unknown.forEach((k) => unknown.add(k))
      notes.push(...out.errors)
    } catch (err) {
      r.keys.forEach((k) => unknown.add(k))
      notes.push(err.message)
    }
    pending.delete(r)
  }
  try {
    await withTimeout(
      (async () => {
        for (let i = 0; i < requests.length; i += PARALLEL) await Promise.all(requests.slice(i, i + PARALLEL).map(run))
      })(),
    )
  } catch (err) {
    notes.push(err.message)
    for (const r of pending) r.keys.forEach((k) => unknown.add(k))
  }
  for (const k of unknown) byKey.delete(k)
  // Fill what the graph couldn't read from Jira's Development summary.
  const fallback = []
  if (unknown.size) {
    try {
      for (const [k, v] of await devSummaries([...unknown])) {
        const dev = readDevSummary(v)
        if (!dev) continue
        byKey.set(k, dev)
        unknown.delete(k)
        fallback.push(k)
      }
    } catch (err) {
      notes.push(`Jira development summary: ${err.message}`)
    }
  }
  return { byKey, ok: unknown.size < floors.length, unknown: [...unknown], fallback, notes: [...new Set(notes)].map((n) => String(n).slice(0, 300)) }
}
