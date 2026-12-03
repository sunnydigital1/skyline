/**
 * Timelapse: replays a project's history so the city builds itself floor by floor.
 *
 * History comes from each issue's changelog (status changes only). For every issue we know when
 * it was created and when it moved between status categories, so we can rebuild what the
 * project looked like at any moment and hand that to the normal city builder.
 */

const CATS = { new: 'To Do', indeterminate: 'In Progress', done: 'Done' }
const STATUS = Object.fromEntries(Object.entries(CATS).map(([key, name]) => [key, { name, statusCategory: { key, name } }]))

/**
 * Normalised history: Map<issueKey, { created, steps: [{ at, cat }] }>, where the first step is
 * the category the issue was created in and `cat` is 'new' | 'indeterminate' | 'done'.
 *
 * `changelogs` is Map<issueKey, [{ at, fromId, toId }]> (status changes, oldest first) and
 * `categoryOf` maps a status id to its category key. Issues with no usable changelog fall back to
 * the dates Jira keeps on the issue itself.
 */
export function buildHistory(issues, changelogs, categoryOf) {
  const history = new Map()
  for (const issue of issues) {
    const f = issue.fields
    const created = Date.parse(f.created) || Date.now()
    const current = f.status?.statusCategory?.key || 'new'
    const changes = (changelogs?.get(issue.key) || []).filter((c) => categoryOf(c.toId))
    const steps = []
    if (changes.length) {
      steps.push({ at: created, cat: categoryOf(changes[0].fromId) || 'new' })
      for (const c of changes) steps.push({ at: c.at, cat: categoryOf(c.toId) })
    } else {
      // No changelog: use the issue's own dates. Good enough to show when work started and finished.
      const changed = Date.parse(f.statuscategorychangedate) || created
      if (current === 'new') steps.push({ at: created, cat: 'new' })
      else if (current === 'indeterminate') steps.push({ at: created, cat: 'new' }, { at: changed, cat: 'indeterminate' })
      else {
        const doneAt = Date.parse(f.resolutiondate) || changed
        steps.push({ at: created, cat: 'new' })
        if (doneAt - created > 60 * 1000) steps.push({ at: created + (doneAt - created) * 0.45, cat: 'indeterminate' })
        steps.push({ at: doneAt, cat: 'done' })
      }
    }
    // Drop repeats (e.g. two "in progress" statuses in a row) so only category changes count.
    const clean = steps.filter((s, i) => i === 0 || s.cat !== steps[i - 1].cat)
    history.set(issue.key, { created, steps: clean })
  }
  return history
}

/**
 * Every change in the project's history as its own step, oldest first:
 * [{ at, key, cat }]. Ties (common when issues were created or moved in bulk, all stamped the
 * same second) are broken by issue number, so the replay still shows them one at a time.
 */
export function eventList(history) {
  const events = []
  for (const [key, { steps }] of history) steps.forEach((s, i) => events.push({ at: s.at, key, cat: s.cat, step: i }))
  const num = (k) => Number(String(k).split('-').pop()) || 0
  return events.sort((a, b) => a.at - b.at || num(a.key) - num(b.key) || a.step - b.step)
}

/**
 * The project after the first `count` events: issues shaped like Jira's, with status,
 * status-change date and "blocked by" links set to how they stood then. Issues that didn't exist
 * yet are left out. Feed the result to buildCity(issues, time).
 */
export function snapshotAfter(issues, events, count) {
  const at = new Map()
  for (let i = 0; i < count; i++) at.set(events[i].key, events[i])
  const out = []
  for (const issue of issues) {
    const s = at.get(issue.key)
    if (!s) continue
    const f = issue.fields
    out.push({
      ...issue,
      fields: {
        ...f,
        status: STATUS[s.cat],
        statuscategorychangedate: new Date(s.at).toISOString(),
        issuelinks: (f.issuelinks || [])
          .filter((link) => !link.inwardIssue || at.get(link.inwardIssue.key))
          .map((link) => {
            if (!link.inwardIssue) return link
            const blocker = at.get(link.inwardIssue.key)
            return { ...link, inwardIssue: { ...link.inwardIssue, fields: { ...link.inwardIssue.fields, status: STATUS[blocker.cat] } } }
          }),
      },
    })
  }
  return out
}

/**
 * Playback position (0 to 1) for each event, and the date shown at any position.
 *
 * Pure clock time makes quiet weeks drag and busy days flash past (and a project set up in one
 * sitting would replay in a blink), so each event's position is mostly "its turn in line" and
 * partly "when it really happened".
 */
export function makeClock(events) {
  const n = events.length
  if (!n) return { positions: [], timeAt: () => Date.now(), countAt: () => 0, start: Date.now(), end: Date.now() }
  const start = events[0].at - 1
  const end = Math.max(events[n - 1].at + 1, start + 2)
  const span = end - start
  const ORDER = 0.65
  const positions = events.map((e, i) => ORDER * ((i + 0.5) / n) + (1 - ORDER) * ((e.at - start) / span))
  const knots = [{ p: 0, t: start }, ...events.map((e, i) => ({ p: positions[i], t: e.at })), { p: 1, t: end }]
  return {
    positions,
    start,
    end,
    /** How many events have happened by position p. */
    countAt(p) {
      let lo = 0
      let hi = n
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (positions[mid] <= p) lo = mid + 1
        else hi = mid
      }
      return lo
    },
    /** The (approximate) date at position p, for the readout. */
    timeAt(p) {
      if (p <= 0) return start
      if (p >= 1) return end
      let i = 1
      while (i < knots.length - 1 && knots[i].p < p) i++
      const a = knots[i - 1]
      const b = knots[i]
      return a.t + ((p - a.p) / Math.max(1e-9, b.p - a.p)) * (b.t - a.t)
    },
  }
}
