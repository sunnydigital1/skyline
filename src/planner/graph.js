/**
 * Teamwork Graph access for the City Planner: the pull requests and deployments linked to each
 * issue. Runs as the person chatting (asUser), so it only returns what they can already see.
 *
 * The query text and result parsing live in static/skyline/src/devinfo.js, shared with the city
 * view, so the agent and the 3D city always agree about what is live.
 */
import api from '@forge/api'
import { deliveryRequests, readBatch, applyFallback, OPERATION } from '../../static/skyline/src/devinfo.js'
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
 * Returns { byKey: Map<key, { pullRequests, deployments }>, ok, unknown, fallback, notes }.
 * The Teamwork Graph is the source. Any part of an issue it couldn't read (pull requests or
 * deployments) is filled from Jira's Development summary; fallback lists those issues. unknown
 * lists issues neither could read; ok is false only when nothing at all could be read.
 */
export async function delivery(cloudId, floors) {
  const byKey = new Map()
  const notes = []
  const missing = new Map()
  const missAll = (keys) => keys.forEach((k) => missing.set(k, new Set(['p', 'd'])))
  if (!floors.length) return { byKey, ok: true, unknown: [], fallback: [], notes }
  if (!cloudId) {
    notes.push('the site id was not available')
    missAll(floors.map((f) => f.key))
  } else {
    const requests = deliveryRequests(cloudId, floors)
    const pending = new Set(requests)
    const run = async (r) => {
      try {
        const out = readBatch(r, await send(r))
        for (const [k, v] of out.byKey) byKey.set(k, v)
        for (const [k, parts] of out.missing) missing.set(k, new Set([...(missing.get(k) || []), ...parts]))
        notes.push(...out.errors)
      } catch (err) {
        missAll(r.keys)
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
      for (const r of pending) missAll(r.keys)
    }
  }
  let values = new Map()
  if (missing.size) {
    try {
      values = await devSummaries([...missing.keys()])
    } catch (err) {
      notes.push(`Jira development summary: ${err.message}`)
    }
  }
  const { fallback, unknown } = applyFallback(byKey, missing, values)
  return { byKey, ok: unknown.length < floors.length, unknown, fallback, notes: [...new Set(notes)].map((n) => String(n).slice(0, 300)) }
}
