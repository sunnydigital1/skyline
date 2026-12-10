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
const { issues, graph } = await import('@forge/api')
const ctx = { installContext: 'ari:cloud:jira::site/11111111-2222-3333-4444-555555555555' }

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

/* ---------- Delivery status (Teamwork Graph) ---------- */
{
  // Independent facts: ask the fake graph directly, one issue at a time, and judge them here.
  globalThis.window = globalThis.window || {}
  const { createMockClient } = await import('../static/skyline/src/mock.js')
  const { byKey: rawDev } = await createMockClient().delivery(work.map((i) => ({ key: i.key, id: i.id })))
  const prs = (k) => rawDev.get(k)?.pullRequests || []
  const deps = (k) => rawDev.get(k)?.deployments || []
  const liveRaw = (k) => deps(k).some((d) => d.state === 'SUCCESSFUL' && d.environmentType === 'PRODUCTION')
  const openRaw = (k) => !liveRaw(k) && prs(k).some((p) => p.status === 'OPEN' || p.status === 'DRAFT')
  const mergedRaw = (k) => !liveRaw(k) && !openRaw(k) && prs(k).some((p) => p.status === 'MERGED')
  const doneRaw = (k) => cat(issues.find((i) => i.key === k)) === 'done'
  const knownUrls = new Set([...rawDev.values()].flatMap((d) => [...d.pullRequests, ...d.deployments].map((x) => x.url)))

  const d = await actions.deliveryStatus({ projectKey: 'PAY' }, ctx)
  checkGrounding('delivery', d)
  check('delivery: available with a working graph', d.available === true)
  check('delivery: counts match the lists', ['doneButNotLive', 'liveButNotDone', 'openPullRequests', 'mergedNotLive', 'live'].every((g) => d[g].length === d.counts[g]))
  check('delivery: live matches a raw recount', d.counts.live === work.filter((i) => liveRaw(i.key)).length)
  check('delivery: open PRs match a raw recount', d.counts.openPullRequests === work.filter((i) => openRaw(i.key)).length)
  check('delivery: merged-not-live matches a raw recount', d.counts.mergedNotLive === work.filter((i) => mergedRaw(i.key)).length)
  check('delivery: done-not-live matches a raw recount', d.counts.doneButNotLive === work.filter((i) => doneRaw(i.key) && (openRaw(i.key) || mergedRaw(i.key))).length)
  check('delivery: live-not-done matches a raw recount', d.counts.liveButNotDone === work.filter((i) => !doneRaw(i.key) && liveRaw(i.key)).length)
  check('delivery: every issue is counted once', d.counts.live + d.counts.openPullRequests + d.counts.mergedNotLive + d.counts.noCodeLinked + d.counts.couldNotRead === raw.issues)
  check('delivery: nothing unreadable with a healthy graph', d.counts.couldNotRead === 0 && d.couldNotRead.length === 0)
  for (const x of d.live) check(`delivery: ${x.key} really has a successful production deployment`, liveRaw(x.key))
  for (const x of d.openPullRequests) check(`delivery: ${x.key} really has an open pull request`, openRaw(x.key))
  for (const x of d.mergedNotLive) check(`delivery: ${x.key} really is merged and not deployed`, mergedRaw(x.key))
  for (const x of d.doneButNotLive) check(`delivery: ${x.key} really is Done in Jira and not live`, doneRaw(x.key) && !liveRaw(x.key))
  for (const x of d.liveButNotDone) check(`delivery: ${x.key} really is live and not Done`, liveRaw(x.key) && !doneRaw(x.key))
  walk(d, (v, path) => {
    if (/(pullRequest|deployment)\.link$/.test(path)) check(`delivery: ${path} is a link the graph returned`, knownUrls.has(v))
    if (/pullRequest\.number$/.test(path)) {
      const key = d[path.split('[')[0]][Number(/\[(\d+)\]/.exec(path)[1])].key
      check(`delivery: ${key} PR number is the graph's`, prs(key).some((p) => p.number === v))
    }
  })

  const o2 = await actions.cityOverview({ projectKey: 'PAY' }, ctx)
  checkGrounding('overview with delivery', o2)
  check('delivery: overview counts agree with get-delivery-status', ['openPullRequests', 'mergedNotLive', 'live', 'doneButNotLive', 'liveButNotDone'].every((k) => o2.delivery.counts[k] === d.counts[k]))
  for (const b of o.buildings) {
    const r = await actions.buildingReport({ projectKey: 'PAY', building: b.epic || 'Unplanned' }, ctx)
    checkGrounding(`building ${b.name} with delivery`, r)
    for (const g of ['needsAttention', 'inReview', 'inProgress', 'toDo', 'done']) {
      for (const x of r[g]) {
        if (x.code === 'Live in production') check(`delivery: ${x.key} labelled live really is`, liveRaw(x.key))
        if (/open$/.test(x.code || '')) check(`delivery: ${x.key} labelled PR open really is`, openRaw(x.key))
        if (!x.code) check(`delivery: ${x.key} with no label has nothing open or live`, !liveRaw(x.key) && !openRaw(x.key) && !mergedRaw(x.key))
      }
    }
  }

  // When the graph can't be read and there's no fallback, nothing about delivery is stated.
  graph.devField = false
  for (const mode of ['errors', 'empty', 'throw']) {
    graph.mode = mode
    const u = await actions.deliveryStatus({ projectKey: 'PAY' }, ctx)
    check(`delivery (${mode}): says it is unavailable`, u.available === false && /unknown/.test(u.summary))
    check(`delivery (${mode}): states no counts or lists`, !u.counts && !u.live && !u.openPullRequests)
    const ov = await actions.cityOverview({ projectKey: 'PAY' }, ctx)
    check(`delivery (${mode}): overview still answers`, ov.totals?.issues === raw.issues && ov.delivery.available === false && !ov.delivery.counts)
    check(`delivery (${mode}): no issue gets a code label`, ov.needsAttention.every((x) => !x.code))
  }
  graph.mode = 'ok'

  // With Jira's Development field available, a failed graph falls back to it, and says so.
  graph.devField = true
  for (const mode of ['errors', 'throw']) {
    graph.mode = mode
    const f = await actions.deliveryStatus({ projectKey: 'PAY' }, ctx)
    checkGrounding(`delivery fallback (${mode})`, f)
    check(`delivery fallback (${mode}): available`, f.available === true)
    check(`delivery fallback (${mode}): live matches a raw recount`, f.counts.live === d.counts.live)
    check(`delivery fallback (${mode}): open PRs match a raw recount`, f.counts.openPullRequests === d.counts.openPullRequests)
    check(`delivery fallback (${mode}): merged-not-live matches`, f.counts.mergedNotLive === d.counts.mergedNotLive)
    check(`delivery fallback (${mode}): done-not-live matches`, f.counts.doneButNotLive === d.counts.doneButNotLive)
    const withCode = new Set([...f.live, ...f.openPullRequests, ...f.mergedNotLive].map((x) => x.key))
    check(`delivery fallback (${mode}): every issue with code is marked as from the Development summary`, [...withCode].every((k) => (f.fromJiraDevelopmentSummary || []).includes(k)))
    check(`delivery fallback (${mode}): the graph error is reported`, f.graphErrors?.length > 0)
    check(`delivery fallback (${mode}): no invented PR links or titles`, [...f.live, ...f.openPullRequests, ...f.mergedNotLive].every((x) => !x.pullRequest?.link && !x.pullRequest?.title))
  }
  graph.mode = 'ok'

  // Pull requests come back but deployments fail: keep the graph's PR details, deployments from Jira.
  graph.mode = 'deploysFail'
  const df = await actions.deliveryStatus({ projectKey: 'PAY' }, ctx)
  checkGrounding('delivery (deployments fail)', df)
  check('delivery (deployments fail): live matches the healthy graph', df.counts.live === d.counts.live)
  check('delivery (deployments fail): merged-not-live matches', df.counts.mergedNotLive === d.counts.mergedNotLive)
  check('delivery (deployments fail): open PRs match', df.counts.openPullRequests === d.counts.openPullRequests)
  check('delivery (deployments fail): done-not-live matches', df.counts.doneButNotLive === d.counts.doneButNotLive)
  check('delivery (deployments fail): open PRs keep the graph\'s links and titles', df.openPullRequests.every((x) => x.pullRequest?.link && x.pullRequest?.title))
  check('delivery (deployments fail): live issues keep their PR links from the graph', df.live.every((x) => !x.pullRequest || knownUrls.has(x.pullRequest.link)))
  check('delivery (deployments fail): only issues with deployments are marked as from the Development summary', (df.fromJiraDevelopmentSummary || []).every((k) => deps(k).length > 0))
  graph.mode = 'ok'

  // One issue's record comes back broken: only that issue is unknown, everything else still counts.
  const victim = d.live[0].key
  graph.mode = 'partial'
  graph.partialKey = victim
  graph.devField = false
  const p = await actions.deliveryStatus({ projectKey: 'PAY' }, ctx)
  checkGrounding('delivery (partial)', p)
  check('delivery (partial): still available', p.available === true)
  check('delivery (partial): the broken issue is listed as unreadable', p.couldNotRead.length === 1 && p.couldNotRead[0].key === victim && p.counts.couldNotRead === 1)
  check('delivery (partial): ...and appears in no other list', ['doneButNotLive', 'liveButNotDone', 'openPullRequests', 'mergedNotLive', 'live'].every((g) => !p[g].some((x) => x.key === victim)))
  check('delivery (partial): ...and the summary names it', p.summary.includes(victim))
  check('delivery (partial): other counts are unchanged', p.counts.live === d.counts.live - 1 && p.counts.openPullRequests === d.counts.openPullRequests && p.counts.mergedNotLive === d.counts.mergedNotLive)
  check('delivery (partial): every issue is counted once', p.counts.live + p.counts.openPullRequests + p.counts.mergedNotLive + p.counts.noCodeLinked + p.counts.couldNotRead === raw.issues)
  const po = await actions.cityOverview({ projectKey: 'PAY' }, ctx)
  check('delivery (partial): overview agrees', po.delivery.available && po.delivery.counts.couldNotRead === 1 && po.delivery.counts.live === p.counts.live)
  graph.devField = true
  const pf = await actions.deliveryStatus({ projectKey: 'PAY' }, ctx)
  check('delivery (partial + fallback): the broken issue is filled from the Development summary', pf.counts.couldNotRead === 0 && pf.fromJiraDevelopmentSummary?.length === 1 && pf.fromJiraDevelopmentSummary[0] === victim)
  check('delivery (partial + fallback): counts match the healthy graph', pf.counts.live === d.counts.live && pf.counts.openPullRequests === d.counts.openPullRequests)
  graph.mode = 'ok'
  check('delivery: operation name follows the company_operation rule', graph.calls.every((c) => /^[a-z]{3,}_[A-Za-z]{4,}$/.test(c.operationName)))
}

console.log(`\n${passed} grounding checks passed, ${failures.length} failed.`)
for (const f of failures) console.log(`  FAIL ${f}`)
process.exit(failures.length ? 1 : 0)
