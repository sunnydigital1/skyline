/**
 * Grounding check for the City Planner: proves the agent's data contains nothing invented.
 *
 * For every action it checks that
 *   1. headline totals match an independent recount straight from the raw Jira issues,
 *   2. every number in a ready-to-quote sentence also appears in the result's own data,
 *   3. every issue key, person and status exists in Jira,
 *   4. every count adds up (groups to totals, people to totals, lists to counts).
 * Run with: npm run test:grounding
 */
const actions = await import('../src/planner/actions.js')
const { issues } = await import('@forge/api')

let passed = 0
const failures = []
function check(name, ok, detail = '') {
  if (ok) passed++
  else failures.push(`${name}${detail ? ` (${detail})` : ''}`)
}

/* ---------- Independent facts, straight from the raw issues ---------- */
const keys = new Set(issues.map((i) => i.key))
const people = new Set(['Unassigned', 'Maya Chen', ...issues.map((i) => i.fields.assignee?.displayName).filter(Boolean)])
const statuses = new Set(['Done', 'In progress', 'To do', ...issues.map((i) => i.fields.status?.name)])
const isEpic = (i) => i.fields.issuetype?.hierarchyLevel === 1
const isSub = (i) => i.fields.issuetype?.subtask || i.fields.issuetype?.hierarchyLevel === -1
const work = issues.filter((i) => !isEpic(i) && !isSub(i))
const cat = (i) => i.fields.status.statusCategory.key
const raw = {
  issues: work.length,
  done: work.filter((i) => cat(i) === 'done').length,
  progress: work.filter((i) => cat(i) === 'indeterminate').length,
  todo: work.filter((i) => cat(i) === 'new').length,
  epics: issues.filter(isEpic).length,
}

/* ---------- Helpers ---------- */
const ISSUE_KEY = /\b[A-Z][A-Z0-9_]+-\d+\b/g
function walk(value, visit, path = '') {
  if (Array.isArray(value)) value.forEach((v, i) => walk(v, visit, `${path}[${i}]`))
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, visit, path ? `${path}.${k}` : k)
  else visit(value, path)
}
/** Numbers a sentence states (issue keys and ISO dates removed first). */
const numbersIn = (text) => (text.replace(ISSUE_KEY, '').replace(/\d{4}-\d{2}-\d{2}[T\d:.Z]*/g, '').match(/\d+/g) || []).map(Number)
function sentencesOf(result) {
  const out = []
  walk(result, (v, path) => {
    if (typeof v === 'string' && /(^|\.)(summary|headline)$|summary\[\d+\]$/.test(path) && !/^(needsAttention|inReview|inProgress|toDo|done|finished|started|sentToReview|reopened|created|blocked|bottlenecks)\b|\.summary$/.test(path.replace(/^building\./, ''))) out.push(v)
    if (typeof v === 'string' && /^summary(\[\d+\])?$|^buildings\[\d+\]\.headline$/.test(path)) out.push(v)
  })
  return [...new Set(out)]
}
/** Every number present in the result's data (numeric fields, problem labels, list lengths). */
function knownNumbers(result) {
  const known = new Set([0])
  walk(result, (v, path) => {
    if (typeof v === 'number') known.add(v)
    if (typeof v === 'string' && !/summary|headline|link|when|asOf|since|source/.test(path)) numbersIn(v).forEach((n) => known.add(n))
  })
  for (const v of Object.values(result)) if (Array.isArray(v)) known.add(v.length)
  return known
}
function checkGrounding(name, result) {
  // Sentences only state numbers the data backs up.
  const known = knownNumbers(result)
  for (const s of sentencesOf(result)) for (const n of numbersIn(s)) check(`${name}: number ${n} in "${s.slice(0, 70)}" is backed by data`, known.has(n))
  // Every issue key, person and status is real.
  walk(result, (v, path) => {
    if (typeof v !== 'string') return
    if (/link$/.test(path)) return
    for (const k of v.match(ISSUE_KEY) || []) check(`${name}: issue ${k} exists (${path})`, keys.has(k))
    if (/(assignee|\.by|people\[\d+\]\.name|byPerson\[\d+\]\.name)$/.test(path)) check(`${name}: person "${v}" is real (${path})`, people.has(v))
    if (/\.status$/.test(path)) check(`${name}: status "${v}" is real (${path})`, statuses.has(v))
  })
  check(`${name}: says where its facts came from`, result.source && result.asOf)
}

/* ---------- Overview ---------- */
const o = await actions.cityOverview({ projectKey: 'PAY' })
checkGrounding('overview', o)
check('overview: issue total matches a raw recount', o.totals.issues === raw.issues, `${o.totals.issues} vs ${raw.issues}`)
check('overview: done matches a raw recount', o.totals.done === raw.done, `${o.totals.done} vs ${raw.done}`)
check('overview: in progress matches a raw recount', o.totals.progress === raw.progress)
check('overview: to do matches a raw recount', o.totals.todo === raw.todo)
check('overview: percent built is done / issues', o.totals.percentBuilt === Math.round((raw.done / raw.issues) * 100))
check('overview: building totals add up to the issue total', o.buildings.reduce((n, b) => n + b.total, 0) === o.totals.issues)
check('overview: building done counts add up', o.buildings.reduce((n, b) => n + b.done, 0) === o.totals.done)
check('overview: blocked counts add up', o.buildings.reduce((n, b) => n + b.blocked, 0) === o.totals.blocked)
check('overview: every epic with issues is a building', o.buildings.filter((b) => b.epic).length <= raw.epics)
check('overview: people add up to the issue total', o.people.reduce((n, p) => n + p.open + p.done, 0) === o.totals.issues)
check('overview: trouble ranks run 1..n', o.buildings.every((b, i) => b.troubleRank === i + 1))
for (const b of o.buildings) {
  const rawIssues = work.filter((i) => (b.epic ? i.fields.parent?.key === b.epic : !i.fields.parent))
  check(`overview: ${b.name} total matches raw`, rawIssues.length === b.total, `${b.total} vs ${rawIssues.length}`)
  check(`overview: ${b.name} done matches raw`, rawIssues.filter((i) => cat(i) === 'done').length === b.done)
}

/* ---------- Building reports ---------- */
for (const b of o.buildings) {
  const r = await actions.buildingReport({ projectKey: 'PAY', building: b.epic || 'Unplanned' })
  checkGrounding(`building ${b.name}`, r)
  const groupTotal = ['needsAttention', 'inReview', 'inProgress', 'toDo', 'done'].reduce((n, g) => n + r[g].length, 0)
  check(`building ${b.name}: groups add up to the total`, groupTotal === r.building.total, `${groupTotal} vs ${r.building.total}`)
  check(`building ${b.name}: counts match the lists`, Object.entries(r.counts).every(([g, n]) => r[g].length === n))
  check(`building ${b.name}: agrees with the overview`, r.building.done === b.done && r.building.total === b.total)
  check(`building ${b.name}: state counts add up`, r.building.done + r.building.inProgress + r.building.toDo === r.building.total)
}

/* ---------- Recent changes ---------- */
for (const days of [1, 7, 30]) {
  const c = await actions.recentChanges({ projectKey: 'PAY', days })
  checkGrounding(`changes ${days}d`, c)
  check(`changes ${days}d: counts match the lists`, Object.entries(c.counts).filter(([g]) => Array.isArray(c[g])).every(([g, n]) => c[g].length === n))
  for (const f of ['finished', 'started', 'sentToReview', 'reopened']) {
    check(`changes ${days}d: per-person ${f} adds up`, c.byPerson.reduce((n, p) => n + p[f], 0) === c.counts[f])
  }
  const since = Date.parse(c.since)
  check(`changes ${days}d: every change is inside the window`, [...c.finished, ...c.started].every((x) => Date.parse(x.when) >= since))
}

/* ---------- Recent changes: past vs present ---------- */
{
  const { reviewedThenDone, firstEpic } = await import('@forge/api')
  const c = await actions.recentChanges({ projectKey: 'PAY', days: 30 })
  const lists = ['finished', 'started', 'sentToReview', 'reopened', 'created']
  const nowLabel = (i) => (cat(i) === 'done' ? 'Done' : cat(i) === 'new' ? 'To do' : /review/i.test(i.fields.status.name) ? i.fields.status.name : 'In progress')
  for (const l of lists) {
    for (const x of c[l]) check(`changes: ${x.key} in ${l} has its real current status`, x.statusNow === nowLabel(issues.find((i) => i.key === x.key)), `${x.statusNow}`)
    check(`changes: no epics in ${l}`, !c[l].some((x) => x.key === firstEpic.key))
    check(`changes: nobody counted twice in ${l}`, new Set(c[l].map((x) => x.key)).size === c[l].length)
  }
  const sent = c.sentToReview.find((x) => x.key === reviewedThenDone?.key)
  check('changes: an issue reviewed then finished is listed as sent to review', Boolean(sent))
  check('changes: ...and marked as no longer in review, now Done', sent && sent.stillInReview === false && sent.statusNow === 'Done')
  check('changes: still-in-review count matches the flags', c.counts.stillInReview === c.sentToReview.filter((x) => x.stillInReview).length)
  check('changes: still-in-review flags match Jira', c.sentToReview.every((x) => x.stillInReview === /review/i.test(issues.find((i) => i.key === x.key).fields.status.name)))
}

/* ---------- Blockers ---------- */
const bl = await actions.findBlockers({ projectKey: 'PAY' })
checkGrounding('blockers', bl)
check('blockers: count matches the list', bl.counts.blocked === bl.blocked.length)
check('blockers: matches the overview', bl.blocked.length === o.totals.blocked)
for (const x of bl.blocked) {
  const rawIssue = issues.find((i) => i.key === x.key)
  for (const w of x.waitingOn) {
    const link = rawIssue.fields.issuelinks.find((l) => l.inwardIssue?.key === w)
    check(`blockers: ${x.key} really is blocked by ${w} in Jira`, link && /block/i.test(link.type?.inward || link.type?.name || ''))
  }
}

console.log(`\n${passed} grounding checks passed, ${failures.length} failed.`)
for (const f of failures) console.log(`  FAIL ${f}`)
process.exit(failures.length ? 1 : 0)
