/**
 * A fake Jira client for local development and screenshots (vite --mode mock).
 * It turns the sample city into issues shaped like Jira's REST responses.
 */
import { SAMPLE_EPICS, SAMPLE_LOOSE } from './sample.js'
import { readDelivery } from './devinfo.js'

const CAT = {
  todo: { key: 'new', name: 'To Do' },
  progress: { key: 'indeterminate', name: 'In Progress' },
  done: { key: 'done', name: 'Done' },
}
const PEOPLE = ['Maya Chen', 'Dev Patel', 'Sam Ortiz', 'Priya Nair', 'Leo Brooks']

function isoDaysAgo(days) {
  return new Date(Date.now() - days * 86400000).toISOString()
}
function dateIn(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)
}

function mockIssues() {
  const issues = []
  let n = 1
  const byTitle = new Map()
  const make = (summary, opts) => {
    const key = `PAY-${n++}`
    const state = opts.status || 'todo'
    // Some work in progress is waiting on review (same Jira category, different status name).
    const review = state === 'progress' && !opts.epic && n % 2 === 0
    const issue = {
      key,
      fields: {
        summary,
        status: { name: review ? 'In Review' : CAT[state].name, statusCategory: CAT[state] },
        issuetype: { name: opts.type || 'Story', hierarchyLevel: opts.epic ? 1 : 0, subtask: false },
        parent: opts.parent ? { key: opts.parent } : undefined,
        assignee: opts.epic ? null : { displayName: PEOPLE[n % PEOPLE.length] },
        priority: { name: opts.priority || 'Medium' },
        duedate: opts.due !== undefined ? dateIn(opts.due) : null,
        created: isoDaysAgo(30 - n * 0.4),
        // Mock some long-running work so the "stuck in progress" signal shows up locally.
        statuscategorychangedate: isoDaysAgo(state === 'progress' && n % 3 === 0 ? 7 : 1),
        issuelinks: [],
      },
    }
    issues.push(issue)
    byTitle.set(summary, issue)
    return issue
  }

  for (const epic of SAMPLE_EPICS) {
    const e = make(epic.summary, { epic: true, type: 'Epic', status: 'progress' })
    for (const s of epic.stories) make(s.summary, { ...s, parent: e.key })
  }
  for (const s of SAMPLE_LOOSE) make(s.summary, s)

  // Wire up "is blocked by" links the way Jira returns them on the blocked issue.
  for (const epic of SAMPLE_EPICS) {
    for (const s of epic.stories) {
      if (!s.blockedBy) continue
      const blocked = byTitle.get(s.summary)
      const blocker = byTitle.get(s.blockedBy)
      blocked.fields.issuelinks.push({
        type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
        inwardIssue: { key: blocker.key, fields: { status: blocker.fields.status } },
      })
    }
  }
  return issues
}

export function createMockClient({ empty = false, demo = false, burst = false, nocode = false } = {}) {
  let issues = empty ? [] : mockIssues()
  // ?burst: everything created in one go and moved seconds later, like a freshly seeded project.
  if (burst) {
    const t0 = Date.now() - 3600000
    for (const i of issues) {
      i.fields.created = new Date(t0).toISOString()
      if (i.fields.status.statusCategory.key === 'indeterminate') i.fields.statuscategorychangedate = new Date(t0 + 60000).toISOString()
    }
  }
  let version = 0

  /** Moves an issue to a status category ('todo' | 'progress' | 'done'), like a teammate would. */
  let move = function (key, state) {
    const issue = issues.find((i) => i.key === key)
    if (!issue) return
    // 'review' is in the In Progress category, with a review status name.
    const cat = state === 'review' ? CAT.progress : CAT[state]
    issue.fields.status = { name: state === 'review' ? 'In Review' : cat.name, statusCategory: cat }
    issue.fields.statuscategorychangedate = new Date().toISOString()
    // Keep "is blocked by" links in step with the blocker's new status.
    for (const other of issues) {
      for (const link of other.fields.issuelinks) {
        if (link.inwardIssue?.key === key) link.inwardIssue.fields.status = issue.fields.status
      }
    }
    version++
  }

  /** Finishes the building closest to done, one floor per call, so a demo reaches a topping out. */
  function stepTowardCompletion() {
    const epics = issues.filter((i) => i.fields.issuetype.hierarchyLevel === 1)
    const open = epics
      .map((e) => ({ e, kids: issues.filter((i) => i.fields.parent?.key === e.key) }))
      .map((x) => ({ ...x, left: x.kids.filter((k) => k.fields.status.statusCategory.key !== 'done') }))
      .filter((x) => x.left.length)
      .sort((a, b) => a.left.length - b.left.length)
    const target = open[0]?.left[0]
    if (!target) return null
    move(target.key, target.fields.status.statusCategory.key === 'new' ? 'progress' : 'done')
    return target.key
  }

  // A made-up but believable history for the timelapse: issues are created over a few weeks,
  // picked up a few days later, and finished a few days after that.
  const changes = new Map()
  const STATUS_ID = { new: '1', indeterminate: '3', done: '10001' }
  function seedHistory() {
    changes.clear()
    let n = 0
    for (const issue of issues) {
      n++
      const created = Date.parse(issue.fields.created)
      const cat = issue.fields.status.statusCategory.key
      const list = []
      const jitter = ((n * 7919) % 100) / 100
      if (burst && cat !== 'new') {
        list.push({ at: created + 30000 + n * 1000, fromId: STATUS_ID.new, toId: STATUS_ID.indeterminate })
        if (cat === 'done') list.push({ at: created + 90000 + n * 1000, fromId: STATUS_ID.indeterminate, toId: STATUS_ID.done })
      } else if (cat !== 'new') {
        const started = cat === 'indeterminate' ? Date.parse(issue.fields.statuscategorychangedate) : created + (1 + jitter * 3) * 86400000
        list.push({ at: Math.max(created + 3600000, started), fromId: STATUS_ID.new, toId: STATUS_ID.indeterminate })
        if (cat === 'done') {
          const done = Math.min(Date.now() - 3600000, list[0].at + (1 + ((n * 104729) % 100) / 25) * 86400000)
          list.push({ at: Math.max(list[0].at + 3600000, done), fromId: STATUS_ID.indeterminate, toId: STATUS_ID.done })
        }
      }
      changes.set(issue.key, list)
    }
  }
  seedHistory()
  const realMove = move
  move = (key, state) => {
    const issue = issues.find((i) => i.key === key)
    const from = issue?.fields.status.statusCategory.key
    realMove(key, state)
    if (issue) (changes.get(key) || changes.set(key, []).get(key)).push({ at: Date.now(), fromId: STATUS_ID[from], toId: STATUS_ID[(state === 'review' ? CAT.progress : CAT[state]).key] })
  }

  // Issues the preview has "deployed" (skylineMock.ship), to show code going live.
  const shipped = new Set()
  function ship(key) {
    shipped.add(key)
    version++
  }

  if (demo) setInterval(stepTowardCompletion, 5000)
  // Handy from the browser console or a test: skylineMock.move('PAY-3', 'done')
  window.skylineMock = { move: (k, st) => move(k, st), ship, stepTowardCompletion, get issues() { return issues } }

  return {
    async project() {
      return { id: '10000', key: 'PAY', name: 'Payments App', issueTypes: [] }
    },
    async issues() {
      await new Promise((r) => setTimeout(r, 300))
      return issues
    },
    async statusCategories() {
      const map = { 1: 'new', 3: 'indeterminate', 10001: 'done' }
      return (id) => map[id]
    },
    async statusChangelogs() {
      await new Promise((r) => setTimeout(r, 200))
      return changes
    },
    /**
     * Made-up pull requests and deployments for the preview (the real app reads them from the
     * Teamwork Graph). Covers every case: open PRs, merged but not live, live, work marked Done
     * that isn't live, and live code whose issue is still open.
     */
    async delivery(floors) {
      const byKey = new Map()
      // ?nocode: a site with no GitHub, Bitbucket or GitLab connected (every issue reads back empty).
      if (nocode) {
        for (const f of floors) byKey.set(f.key, { pullRequests: [], deployments: [] })
        return { byKey, ok: true, unknown: [], fallback: [], notes: [] }
      }
      for (const f of floors) {
        const issue = issues.find((i) => i.key === f.key)
        if (!issue) continue
        const n = Number(f.key.split('-')[1])
        const cat = issue.fields.status.statusCategory.key
        const review = /review/i.test(issue.fields.status.name)
        const pr = (status) => ({ id: `pr-${n}`, displayId: `#${n}`, title: `${f.key} ${issue.fields.summary}`, status, url: `https://github.com/sample/payments/pull/${n}`, lastUpdatedAt: new Date().toISOString() })
        const deploy = { id: `dep-${n}`, displayName: 'Deploy to production', state: 'SUCCESSFUL', environment: { displayName: 'production', type: 'PRODUCTION' }, url: 'https://github.com/sample/payments/actions', lastUpdatedAt: new Date().toISOString() }
        let dev = null
        if (shipped.has(f.key)) dev = { pr: pr('MERGED'), deploy }
        else if (review) dev = { pr: pr('OPEN') }
        else if (cat === 'indeterminate' && n % 4 === 1) dev = { pr: pr('MERGED'), deploy } // live, but Jira still says in progress
        else if (cat === 'indeterminate' && n % 3 === 0) dev = { pr: pr('DRAFT') }
        else if (cat === 'done' && n % 5 === 1) dev = { pr: pr('MERGED') } // Done, but not deployed
        else if (cat === 'done' && n % 7 === 2) dev = { pr: pr('OPEN') } // Done, but the PR is still open
        else if (cat === 'done' && n % 2 === 0) dev = { pr: pr('MERGED'), deploy }
        if (!dev) continue
        byKey.set(f.key, readDelivery({ keys: [f.key] }, {
          p0: { edges: [{ node: { __typename: 'ExternalPullRequest', ...dev.pr } }] },
          d0: { edges: dev.deploy ? [{ node: { __typename: 'ExternalDeployment', ...dev.deploy } }] : [] },
        }).get(f.key))
      }
      return { byKey, ok: true, notes: [] }
    },
    async fingerprint() {
      return String(version)
    },
    async seed(onProgress) {
      onProgress?.('Creating sample city...')
      await new Promise((r) => setTimeout(r, 500))
      issues = mockIssues()
      seedHistory()
      version++
    },
  }
}
