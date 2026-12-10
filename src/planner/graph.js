/**
 * Teamwork Graph access for the City Planner: the pull requests and deployments linked to each
 * issue. Runs as the person chatting (asUser), so it only returns what they can already see.
 *
 * The query text and result parsing live in static/skyline/src/devinfo.js, shared with the city
 * view, so the agent and the 3D city always agree about what is live.
 */
import api from '@forge/api'
import { deliveryRequests, readDelivery, OPERATION } from '../../static/skyline/src/devinfo.js'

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
 * Returns { byKey: Map<key, { pullRequests, deployments }>, ok, notes }.
 * ok is true only when every request came back with data and no errors: the Teamwork Graph
 * answers "successfully" with empty results when it can't read, so empty is not proof of "no code".
 */
export async function delivery(cloudId, floors) {
  const byKey = new Map()
  const notes = []
  if (!cloudId) return { byKey, ok: false, notes: ['the site id was not available'] }
  if (!floors.length) return { byKey, ok: true, notes }
  const requests = deliveryRequests(cloudId, floors)
  let good = 0
  const run = async (r) => {
    try {
      const body = await send(r)
      if (body.errors?.length) notes.push(body.errors[0].message || 'Teamwork Graph error')
      if (body.data && !body.errors?.length) good++
      if (body.data) for (const [k, v] of readDelivery(r, body.data)) byKey.set(k, v)
    } catch (err) {
      notes.push(err.message)
    }
  }
  try {
    await withTimeout(
      (async () => {
        for (let i = 0; i < requests.length; i += PARALLEL) await Promise.all(requests.slice(i, i + PARALLEL).map(run))
      })(),
    )
  } catch (err) {
    notes.push(err.message)
  }
  return { byKey, ok: good === requests.length, notes: [...new Set(notes)] }
}
