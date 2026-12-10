/**
 * Turns raw Jira issues into a city: buildings (epics) made of floors (issues),
 * each floor tagged with its state and any risk signals.
 */

/** Fields Skyline needs for each issue. Keeping the list short keeps the search fast. */
export const ISSUE_FIELDS = [
  'summary',
  'status',
  'issuetype',
  'parent',
  'assignee',
  'priority',
  'duedate',
  'created',
  'updated',
  'statuscategorychangedate',
  'issuelinks',
  'resolutiondate',
]

/** How long work can sit "In Progress" before Skyline calls it stuck. */
export const STALE_DAYS = 5

const DAY = 24 * 60 * 60 * 1000

/** Jira's status categories: 'new' (To do), 'indeterminate' (In progress), 'done'. */
function stateOf(issue) {
  const key = issue.fields.status?.statusCategory?.key
  if (key === 'done') return 'done'
  if (key === 'indeterminate') return 'progress'
  return 'todo'
}

/**
 * Work waiting on review: still "In Progress" as far as Jira's categories go, but the status name
 * says it's with a reviewer or QA. Matching names keeps this working on any team's workflow.
 */
const REVIEW_WORDS = /review|\bqa\b|test|verif|approv|sign.?off/i
function inReview(issue) {
  return stateOf(issue) === 'progress' && REVIEW_WORDS.test(issue.fields.status?.name || '')
}

function isEpic(issue) {
  const t = issue.fields.issuetype || {}
  return t.hierarchyLevel === 1 || t.name === 'Epic'
}

function isSubtask(issue) {
  return !!issue.fields.issuetype?.subtask
}

/**
 * Risk signals for one issue. Each entry is { level: 'blocked' | 'risk', label }.
 *  - blocked: another unfinished issue "blocks" this one
 *  - risk:    overdue, stuck in progress, or an open high-priority bug
 */
export function risksOf(issue, now = Date.now()) {
  const f = issue.fields
  const state = stateOf(issue)
  if (state === 'done') return []
  const risks = []

  // Links on an issue read from its own point of view: an entry with `inwardIssue` uses the
  // link type's inward wording, so "is blocked by" plus an unfinished inward issue = blocked.
  for (const link of f.issuelinks || []) {
    const other = link.inwardIssue
    if (!other || !/blocked by/i.test(link.type?.inward || '')) continue
    if (other.fields?.status?.statusCategory?.key !== 'done') {
      risks.push({ level: 'blocked', label: `Blocked by ${other.key}` })
    }
  }

  if (f.duedate) {
    const due = new Date(`${f.duedate}T23:59:59`).getTime()
    if (due < now) {
      const days = Math.max(1, Math.round((now - due) / DAY))
      risks.push({ level: 'risk', label: `Overdue ${days} day${days === 1 ? '' : 's'}` })
    }
  }

  if (state === 'progress' && f.statuscategorychangedate) {
    const days = Math.floor((now - new Date(f.statuscategorychangedate).getTime()) / DAY)
    if (days >= STALE_DAYS) risks.push({ level: 'risk', label: `In progress ${days} days` })
  }

  const priority = f.priority?.name || ''
  if (f.issuetype?.name === 'Bug' && /highest|high|critical|blocker/i.test(priority)) {
    risks.push({ level: 'risk', label: `${priority} bug` })
  }
  return risks
}

/** The worst risk level among a set of risks: 'blocked' > 'risk' > 'ok'. */
export function worst(risks) {
  if (risks.some((r) => r.level === 'blocked')) return 'blocked'
  if (risks.length) return 'risk'
  return 'ok'
}

/**
 * Builds the city model.
 * @returns {{ buildings: Building[], totals: object }}
 *   Building = { id, key, name, floors: Floor[], done, total, health }
 *   Floor    = { key, summary, state, type, priority, assignee, risks, level }
 */
export function buildCity(issues, now = Date.now()) {
  const byKey = new Map(issues.map((i) => [i.key, i]))
  const epics = issues.filter(isEpic)
  const lots = new Map(epics.map((e) => [e.key, { id: e.key, key: e.key, name: e.fields.summary, floors: [] }]))
  const unplanned = { id: '__unplanned', key: null, name: 'Unplanned', floors: [] }

  // Walk up the parent chain (sub-task -> story -> epic) to find which building a floor belongs to.
  function epicKeyOf(issue) {
    let cur = issue
    for (let i = 0; i < 4 && cur; i++) {
      const parentKey = cur.fields.parent?.key
      if (!parentKey) return null
      if (lots.has(parentKey)) return parentKey
      cur = byKey.get(parentKey)
    }
    return null
  }

  for (const issue of issues) {
    if (isEpic(issue) || isSubtask(issue)) continue // sub-tasks roll up into their story
    const f = issue.fields
    const risks = risksOf(issue, now)
    const floor = {
      key: issue.key,
      id: issue.id,
      summary: f.summary,
      state: stateOf(issue),
      review: inReview(issue),
      status: f.status?.name || '',
      type: f.issuetype?.name || 'Task',
      priority: f.priority?.name || '',
      assignee: f.assignee?.displayName || '',
      due: f.duedate || '',
      created: f.created,
      risks,
      level: worst(risks),
    }
    const lot = lots.get(epicKeyOf(issue)) || unplanned
    lot.floors.push(floor)
  }

  const buildings = [...lots.values(), unplanned].filter((b) => b.floors.length > 0)
  const order = { done: 0, progress: 1, todo: 2 }
  for (const b of buildings) {
    // Built floors at the bottom, work in progress above, planned floors (scaffolding) on top.
    b.floors.sort((a, c) => order[a.state] - order[c.state] || (a.created || '').localeCompare(c.created || ''))
    b.total = b.floors.length
    b.done = b.floors.filter((x) => x.state === 'done').length
    b.review = b.floors.filter((x) => x.review).length
    b.blocked = b.floors.filter((x) => x.level === 'blocked').length
    b.atRisk = b.floors.filter((x) => x.level === 'risk').length
    b.health = b.blocked ? 'blocked' : b.atRisk ? 'risk' : 'ok'
  }
  // Biggest buildings first so they land in the middle of the city.
  buildings.sort((a, c) => c.total - a.total)

  const floors = buildings.flatMap((b) => b.floors)
  const totals = {
    buildings: buildings.length,
    issues: floors.length,
    done: floors.filter((x) => x.state === 'done').length,
    progress: floors.filter((x) => x.state === 'progress').length,
    review: floors.filter((x) => x.review).length,
    todo: floors.filter((x) => x.state === 'todo').length,
    blocked: floors.filter((x) => x.level === 'blocked').length,
    atRisk: floors.filter((x) => x.level === 'risk').length,
  }
  return { buildings, totals }
}

/**
 * What changed between two versions of the city, for live updates.
 *   changes:   floors that are new or moved state / health, with where they live
 *   completed: buildings whose last floor just got done ("topping out")
 *   removed:   floor keys that disappeared (deleted or moved to another project)
 */
export function diffCities(prev, next) {
  const before = new Map()
  const wasComplete = new Set()
  for (const b of prev?.buildings || []) {
    if (b.total && b.done === b.total) wasComplete.add(b.id)
    for (const f of b.floors) before.set(f.key, { state: f.state, review: f.review, level: f.level, code: f.code, buildingId: b.id })
  }
  const changes = []
  const completed = []
  const seen = new Set()
  for (const b of next.buildings) {
    for (const f of b.floors) {
      seen.add(f.key)
      const old = before.get(f.key)
      const base = { key: f.key, summary: f.summary, buildingId: b.id, building: b.name, state: f.state, level: f.level }
      if (!old) changes.push({ ...base, kind: 'added' })
      else if (old.state !== f.state) changes.push({ ...base, kind: f.state === 'done' ? 'done' : f.review ? 'review' : f.state === 'progress' ? 'started' : 'reopened' })
      else if (old.review !== f.review) changes.push({ ...base, kind: f.review ? 'review' : 'started' })
      else if (old.level !== f.level) changes.push({ ...base, kind: f.level === 'blocked' ? 'blocked' : f.level === 'risk' ? 'risk' : 'cleared' })
      else if (old.buildingId !== b.id) changes.push({ ...base, kind: 'moved' })
      // Code moved on (from the Teamwork Graph), only when both cities have delivery status.
      else if (prev?.delivery && next.delivery && old.code !== f.code && f.code !== 'none') {
        changes.push({ ...base, kind: f.code === 'live' ? 'live' : f.code === 'merged' ? 'merged' : 'pr' })
      }
    }
    if (prev && b.total && b.done === b.total && !wasComplete.has(b.id)) completed.push({ id: b.id, name: b.name })
  }
  const removed = [...before.keys()].filter((k) => !seen.has(k))
  return { changes, completed, removed, any: changes.length > 0 || removed.length > 0 }
}

/**
 * A plain-language rundown of one building: what's stuck, what's waiting, what's moving and
 * what's next. Built from the same signals the city shows, so it never says anything the floors
 * don't. Shared by the building panel and the City Planner agent.
 */
export function summarizeBuilding(b) {
  const lines = []
  const keys = (floors) => floors.map((f) => f.key).join(', ')
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
  if (b.total && b.done === b.total) {
    lines.push({ tone: 'done', text: `Topped out. All ${plural(b.total, 'issue is', 'issues are')} done.` })
    return lines.concat(deliveryLines(b))
  }
  const pct = Math.round((b.done / b.total) * 100)
  const started = b.floors.filter((f) => f.state === 'progress').length
  lines.push({ tone: 'info', text: `${pct}% built: ${b.done} of ${b.total} done, ${started} under way, ${b.total - b.done - started} not started.` })
  for (const f of b.floors) {
    for (const r of f.risks) {
      const label = r.label
      if (/^Blocked by/.test(label)) lines.push({ tone: 'blocked', text: `${f.key} (${f.summary}) is blocked by ${label.replace('Blocked by ', '')}.` })
      else if (/^Overdue/.test(label)) lines.push({ tone: 'risk', text: `${f.key} is ${label.replace('Overdue ', '').toLowerCase()} past its due date.` })
      else if (/^In progress/.test(label)) lines.push({ tone: 'risk', text: `${f.key} has been in progress for ${label.replace('In progress ', '')}${f.review ? ', now in review' : ''}${f.assignee ? ` (${f.assignee})` : ''}.` })
      else if (/bug$/i.test(label)) lines.push({ tone: 'risk', text: `${f.key} is a ${label.replace(/ bug$/i, '').toLowerCase()}-priority bug${f.state === 'todo' ? " that hasn't been started" : ''}.` })
    }
  }
  const review = b.floors.filter((f) => f.review)
  if (review.length) lines.push({ tone: 'review', text: `${plural(review.length, 'issue is', 'issues are')} waiting on review: ${keys(review)}.` })
  lines.push(...deliveryLines(b))
  const next = b.floors.find((f) => f.state === 'todo' && f.level === 'ok') || b.floors.find((f) => f.state === 'todo')
  if (next) lines.push({ tone: 'todo', text: `Next up: ${next.key} ${next.summary}.` })
  if (lines.length === 1 && b.health === 'ok') lines.push({ tone: 'done', text: 'Nothing is blocked or at risk.' })
  return lines
}

/**
 * What the linked code says (only when delivery status from the Teamwork Graph is attached; see
 * devinfo.js): work marked Done that isn't live yet, live code whose issue is still open, and open
 * pull requests.
 */
function deliveryLines(b) {
  if (!b.code) return []
  const lines = []
  const label = { open: 'its pull request is still open', merged: 'its code is merged and not in production yet' }
  for (const f of b.floors.filter((x) => x.doneNotLive)) {
    lines.push({ tone: 'risk', text: `${f.key} is Done in Jira, but ${label[f.code]}.` })
  }
  for (const f of b.floors.filter((x) => x.liveNotDone)) {
    lines.push({ tone: 'info', text: `${f.key} is live in production but still ${f.review ? 'in review' : f.state === 'todo' ? 'To do' : 'in progress'} in Jira.` })
  }
  const open = b.floors.filter((x) => x.code === 'open' && !x.doneNotLive)
  if (open.length) {
    lines.push({ tone: 'review', text: `${open.length} ${open.length === 1 ? 'issue has an' : 'issues have'} open pull request${open.length === 1 ? '' : 's'}: ${open.map((f) => f.key).join(', ')}.` })
  }
  return lines
}
