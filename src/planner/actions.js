/**
 * The City Planner's actions. Rovo calls these when a question needs project data, and the same
 * actions are exposed as MCP tools (see rovo:mcp in manifest.yml).
 *
 * Grounding rules (the agent's prompt relies on these):
 *   - Every number comes from the same city model the 3D view uses (static/skyline/src/model.js),
 *     so the agent and the city always agree.
 *   - Anything someone is likely to ask is already counted, ranked or written out here (totals,
 *     per-building and per-person counts, ready-to-quote sentences), so the agent never has to
 *     count, add up, estimate or rank anything itself.
 *   - Every result says where it came from and when (source, asOf).
 * test/grounding.mjs checks that every number and issue key in these results traces back to Jira.
 */
import { buildCity, summarizeBuilding } from '../../static/skyline/src/model.js'
import { attachDelivery, codeText } from '../../static/skyline/src/devinfo.js'
import * as jira from './jira.js'
import * as graph from './graph.js'

const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/
const PROJECT_KEY = /^[A-Z][A-Z0-9_]+$/

/* ---------- Helpers ---------- */

/**
 * Works out which project the question is about: an explicit key or name, the issue or project
 * the person is looking at in Jira, or their only project. Otherwise asks them to pick.
 */
export async function resolveProject(payload = {}) {
  const ctx = payload.context || {}
  const issueKey = ctx.jira?.issueKey || ctx.issueKey
  let wanted = String(payload.projectKey || ctx.jira?.projectKey || ctx.projectKey || '').trim()
  if (!wanted && issueKey) wanted = String(issueKey).split('-')[0]
  if (wanted && PROJECT_KEY.test(wanted.toUpperCase())) {
    try {
      return { project: await jira.getProject(wanted.toUpperCase()) }
    } catch {
      // Not a key after all; try it as a name below.
    }
  }
  const projects = await jira.listProjects()
  if (wanted) {
    const needle = wanted.toLowerCase()
    const match = projects.find((p) => p.name.toLowerCase() === needle) || projects.find((p) => p.name.toLowerCase().includes(needle))
    if (match) return { project: match }
  }
  if (projects.length === 1) return { project: projects[0] }
  return {
    needsInput: {
      question: wanted ? `I couldn't find a project called "${wanted}". Which one did you mean?` : 'Which project should I look at?',
      projects: projects.slice(0, 20),
    },
  }
}

async function loadCity(projectKey) {
  const [issues, base] = await Promise.all([jira.search(`project = "${projectKey}"`), jira.siteUrl()])
  return { city: buildCity(issues), issues, base }
}

/**
 * Adds pull request and deployment status from the Teamwork Graph to a city. Never fails the
 * action it's part of: if the graph can't be read, the result says so and the rest still works.
 */
async function addDelivery(city, payload, context) {
  const floors = city.buildings.flatMap((b) => b.floors)
  const { byKey, ok, unknown, fallback = [], notes } = await graph.delivery(graph.cloudIdOf(payload, context), floors)
  if (!ok) return { available: false, notes }
  attachDelivery(city, byKey)
  // Issues the graph couldn't read get no code status at all (not "no code").
  const unread = new Set(unknown)
  for (const f of floors) if (unread.has(f.key)) Object.assign(f, { code: 'unknown', codeDetail: null, doneNotLive: false, liveNotDone: false })
  return { available: true, unknown: floors.filter((f) => unread.has(f.key)).map((f) => f.key), fallback, notes }
}

const link = (base, key) => (key ? `${base}/browse/${key}` : null)
const pct = (done, total) => (total ? Math.round((done / total) * 100) : 0)

function stateLabel(f) {
  if (f.review) return f.status || 'In review'
  return { done: 'Done', progress: 'In progress', todo: 'To do' }[f.state]
}

function floorOut(f, base, building) {
  return {
    key: f.key,
    summary: f.summary,
    status: stateLabel(f),
    assignee: f.assignee || 'Unassigned',
    ...(f.due ? { due: f.due } : {}),
    ...(f.risks.length ? { problems: f.risks.map((r) => r.label) } : {}),
    ...(building ? { building } : {}),
    ...(f.code === 'unknown' ? { code: "Couldn't read" } : f.code && f.code !== 'none' ? { code: codeText(f) } : {}),
    ...(f.doneNotLive ? { doneButNotLive: true } : {}),
    ...(f.liveNotDone ? { liveButNotDone: true } : {}),
    link: link(base, f.key),
  }
}

/** Ranks buildings so the ones in the most trouble come first. */
function trouble(b) {
  return b.blocked * 100 + b.atRisk * 10 + (b.total - b.done) / Math.max(1, b.total)
}

function findBuilding(city, wanted) {
  const w = String(wanted || '').trim().toLowerCase()
  if (!w) return null
  return (
    city.buildings.find((b) => (b.key || '').toLowerCase() === w) ||
    city.buildings.find((b) => b.name.toLowerCase() === w) ||
    city.buildings.find((b) => b.name.toLowerCase().includes(w) || w.includes(b.name.toLowerCase()))
  )
}

const failure = (err) => ({ error: `Skyline couldn't read Jira: ${err.message}` })

/** Stamps a result with where its facts came from, so answers can say how fresh they are. */
const stamped = (result) => ({ source: 'Skyline city, read live from Jira', asOf: new Date().toISOString(), ...result })

/** Open work per person, counted from the city's floors, busiest first. */
function peopleOf(city) {
  const people = new Map()
  for (const b of city.buildings) {
    for (const f of b.floors) {
      const name = f.assignee || 'Unassigned'
      if (!people.has(name)) people.set(name, { name, open: 0, inProgress: 0, inReview: 0, toDo: 0, blocked: 0, atRisk: 0, done: 0 })
      const p = people.get(name)
      if (f.state === 'done') p.done++
      else {
        p.open++
        if (f.state === 'todo') p.toDo++
        else if (f.review) p.inReview++
        else p.inProgress++
      }
      if (f.level === 'blocked') p.blocked++
      if (f.level === 'risk') p.atRisk++
    }
  }
  return [...people.values()].sort((a, b) => b.open - a.open || a.name.localeCompare(b.name))
}

/* ---------- Actions ---------- */

/** get-city-overview: how the whole project is doing, worst buildings first. */
export async function cityOverview(payload, context) {
  try {
    const { project, needsInput } = await resolveProject(payload)
    if (needsInput) return needsInput
    const { city, base } = await loadCity(project.key)
    const t = city.totals
    if (!t.issues) return stamped({ project, summary: `${project.name} has no issues yet, so there is no city to report on.` })
    const dev = await addDelivery(city, payload, context)
    const buildings = [...city.buildings].sort((a, b) => trouble(b) - trouble(a))
    const attention = buildings
      .flatMap((b) => b.floors.filter((f) => f.level !== 'ok').map((f) => ({ f, b })))
      .sort((x, y) => (x.f.level === 'blocked' ? 0 : 1) - (y.f.level === 'blocked' ? 0 : 1))
      .slice(0, 10)
      .map(({ f, b }) => floorOut(f, base, b.name))
    return stamped({
      project,
      summary:
        `${project.name} is ${pct(t.done, t.issues)}% built: ${t.done} of ${t.issues} issues done across ${t.buildings} buildings (epics). ` +
        `${t.progress} in progress (${t.review} of them in review), ${t.todo} not started. ` +
        `${t.blocked} blocked and ${t.atRisk} at risk.`,
      totals: { ...t, percentBuilt: pct(t.done, t.issues) },
      buildings: buildings.map((b, i) => ({
        troubleRank: i + 1,
        name: b.name,
        epic: b.key,
        health: b.total === b.done ? 'topped out' : b.health === 'ok' ? 'on track' : b.health === 'risk' ? 'at risk' : 'blocked',
        percentBuilt: pct(b.done, b.total),
        done: b.done,
        total: b.total,
        inReview: b.review,
        blocked: b.blocked,
        atRisk: b.atRisk,
        headline: (summarizeBuilding(b)[1] || summarizeBuilding(b)[0]).text,
        link: link(base, b.key),
      })),
      needsAttention: attention,
      needsAttentionTotal: t.blocked + t.atRisk,
      people: peopleOf(city),
      delivery: deliveryBrief(city, dev),
    })
  } catch (err) {
    return failure(err)
  }
}

/** get-building-report: everything about one epic, with a plain-language summary. */
export async function buildingReport(payload, context) {
  try {
    const { project, needsInput } = await resolveProject(payload)
    if (needsInput) return needsInput
    const { city, base } = await loadCity(project.key)
    const dev = await addDelivery(city, payload, context)
    const b = findBuilding(city, payload.building)
    if (!b) {
      return stamped({
        project,
        error: `No building (epic) matches "${payload.building || ''}".`,
        buildings: city.buildings.map((x) => ({ name: x.name, epic: x.key })),
      })
    }
    const group = (fn) => b.floors.filter(fn).map((f) => floorOut(f, base))
    const groups = {
      needsAttention: group((f) => f.level !== 'ok'),
      inReview: group((f) => f.level === 'ok' && f.review),
      inProgress: group((f) => f.level === 'ok' && f.state === 'progress' && !f.review),
      toDo: group((f) => f.level === 'ok' && f.state === 'todo'),
      done: group((f) => f.state === 'done' && f.level === 'ok'),
    }
    return stamped({
      project,
      building: {
        name: b.name,
        epic: b.key,
        link: link(base, b.key),
        percentBuilt: pct(b.done, b.total),
        done: b.done,
        total: b.total,
        inProgress: b.floors.filter((f) => f.state === 'progress').length,
        inReview: b.review,
        toDo: b.floors.filter((f) => f.state === 'todo').length,
        blocked: b.blocked,
        atRisk: b.atRisk,
        toppedOut: b.total > 0 && b.done === b.total,
      },
      summary: summarizeBuilding(b).map((l) => l.text),
      counts: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])),
      ...groups,
      people: peopleOf({ buildings: [b] }),
      delivery: deliveryBrief({ ...city, buildings: [b], totals: { ...city.totals, code: b.code } }, dev),
    })
  } catch (err) {
    return failure(err)
  }
}

/** get-recent-changes: what got done, started, sent to review or created in the last N days. */
export async function recentChanges(payload) {
  try {
    const { project, needsInput } = await resolveProject(payload)
    if (needsInput) return needsInput
    const days = Math.min(30, Math.max(1, Math.round(Number(payload.days) || 7)))
    const since = Date.now() - days * 86400000
    const [allIssues, touched, categoryOf, base] = await Promise.all([
      jira.search(`project = "${project.key}"`),
      jira.search(`project = "${project.key}" AND updated >= -${days}d`, { fields: ['summary', 'created', 'status', 'parent', 'issuetype'] }),
      jira.statusCategories(),
      jira.siteUrl(),
    ])
    const city = buildCity(allIssues)
    // Only floors count (stories, tasks, bugs): epics moving to In Progress isn't work starting.
    const floorOf = new Map(city.buildings.flatMap((b) => b.floors.map((f) => [f.key, { f, b }])))
    const changes = touched.length ? (await jira.statusChanges(touched)).filter((c) => c.at >= since && floorOf.has(c.key)) : []

    // Each list says what happened during the period; "statusNow" says where the issue is today,
    // so "moved to review" is never mistaken for "in review now".
    const item = (c) => {
      const { f, b } = floorOf.get(c.key)
      return { key: c.key, summary: f.summary, building: b.name, by: c.by, when: new Date(c.at).toISOString(), statusNow: stateLabel(f), link: link(base, c.key) }
    }
    /** One entry per issue (its latest matching change), so nothing is counted twice. */
    const latest = (list) => [...new Map(list.map((c) => [c.key, c])).values()].map(item)
    const cat = (id) => categoryOf.get(String(id))
    const finished = latest(changes.filter((c) => cat(c.toId) === 'done'))
    const started = latest(changes.filter((c) => cat(c.toId) === 'indeterminate' && cat(c.fromId) === 'new'))
    const review = latest(changes.filter((c) => cat(c.toId) === 'indeterminate' && /review|\bqa\b|test|verif|approv/i.test(c.toName || ''))).map((x) => ({
      ...x,
      stillInReview: floorOf.get(x.key).f.review,
    }))
    const reopened = latest(changes.filter((c) => cat(c.fromId) === 'done' && cat(c.toId) !== 'done'))
    const created = touched
      .filter((i) => Date.parse(i.fields.created) >= since && floorOf.has(i.key))
      .map((i) => {
        const { f, b } = floorOf.get(i.key)
        return { key: i.key, summary: f.summary, building: b.name, statusNow: stateLabel(f), link: link(base, i.key) }
      })
    const stillInReview = review.filter((x) => x.stillInReview).length
    // Buildings whose last open floor was finished in this window.
    const doneKeys = new Set(finished.map((f) => f.key))
    const toppedOut = city.buildings.filter((b) => b.total && b.done === b.total && b.floors.some((f) => doneKeys.has(f.key))).map((b) => b.name)

    // Who moved what, counted here so the agent doesn't have to.
    const byPerson = new Map()
    const bump = (list, field) => {
      for (const c of list) {
        if (!byPerson.has(c.by)) byPerson.set(c.by, { name: c.by, finished: 0, started: 0, sentToReview: 0, reopened: 0 })
        byPerson.get(c.by)[field]++
      }
    }
    bump(finished, 'finished')
    bump(started, 'started')
    bump(review, 'sentToReview')
    bump(reopened, 'reopened')

    return stamped({
      project,
      period: `the last ${days} day${days === 1 ? '' : 's'}`,
      since: new Date(since).toISOString(),
      summary:
        `In the last ${days} day${days === 1 ? '' : 's'} in ${project.name}: ${finished.length} finished, ${started.length} started, ` +
        `${review.length} sent to review (${stillInReview} still in review now), ${reopened.length} reopened, ${created.length} created.` +
        (toppedOut.length ? ` Topped out: ${toppedOut.join(', ')}.` : ''),
      finished,
      started,
      sentToReview: review,
      reopened,
      created,
      toppedOut,
      counts: { finished: finished.length, started: started.length, sentToReview: review.length, stillInReview, reopened: reopened.length, created: created.length },
      byPerson: [...byPerson.values()].sort((a, b) => b.finished - a.finished || b.started - a.started || a.name.localeCompare(b.name)),
    })
  } catch (err) {
    return failure(err)
  }
}

/** find-blockers: what's blocked, what it's waiting on, and which issues hold up the most work. */
export async function findBlockers(payload) {
  try {
    const { project, needsInput } = await resolveProject(payload)
    if (needsInput) return needsInput
    const { city, issues, base } = await loadCity(project.key)
    const floors = new Map(city.buildings.flatMap((b) => b.floors.map((f) => [f.key, { f, b }])))
    const byKey = new Map(issues.map((i) => [i.key, i]))
    const bottlenecks = new Map()
    const blocked = []
    for (const { f, b } of floors.values()) {
      const waits = f.risks.filter((r) => r.level === 'blocked').map((r) => r.label.replace('Blocked by ', ''))
      if (!waits.length) continue
      blocked.push({ ...floorOut(f, base, b.name), waitingOn: waits })
      for (const k of waits) {
        if (!bottlenecks.has(k)) bottlenecks.set(k, [])
        bottlenecks.get(k).push(f.key)
      }
    }
    const describe = (key) => {
      const hit = floors.get(key)
      if (hit) return { ...floorOut(hit.f, base, hit.b.name) }
      const raw = byKey.get(key)
      return { key, summary: raw?.fields.summary || '(in another project or hidden)', status: raw?.fields.status?.name || 'Unknown', link: link(base, key) }
    }
    const ranked = [...bottlenecks.entries()]
      .sort((a, b) => b[1].length - a[1].length)
      .map(([key, holds]) => ({ ...describe(key), holdsUp: holds }))
    return stamped({
      project,
      summary: blocked.length
        ? `${blocked.length} issue${blocked.length === 1 ? ' is' : 's are'} blocked in ${project.name}, waiting on ${ranked.length} other issue${ranked.length === 1 ? '' : 's'}. ` +
          `The biggest bottleneck is ${ranked[0].key} (${ranked[0].summary}), holding up ${ranked[0].holdsUp.length}.`
        : `Nothing is blocked in ${project.name} right now.`,
      bottlenecks: ranked,
      blocked,
      counts: { blocked: blocked.length, bottlenecks: ranked.length },
    })
  } catch (err) {
    return failure(err)
  }
}

/** A short delivery block for the overview and building report. */
function deliveryBrief(city, dev) {
  if (!dev.available) return { available: false, summary: unavailableText(dev.notes) }
  const c = city.totals.code
  const unknown = dev.unknown.filter((k) => city.buildings.some((b) => b.floors.some((f) => f.key === k)))
  return {
    available: true,
    summary: deliverySentence(c) + unknownSentence(unknown),
    counts: { openPullRequests: c.open, mergedNotLive: c.merged, live: c.live, doneButNotLive: c.doneNotLive, liveButNotDone: c.liveNotDone, couldNotRead: unknown.length },
    ...(unknown.length ? { couldNotRead: unknown } : {}),
    ...sourceInfo(city, dev),
  }
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

function deliverySentence(c) {
  if (!c.open && !c.merged && !c.live) return 'No pull requests or deployments are linked to these issues.'
  return (
    `${plural(c.live, 'issue is', 'issues are')} live in production, ${plural(c.merged, 'is', 'are')} merged but not live yet, ` +
    `and ${plural(c.open, 'has', 'have')} an open pull request. ` +
    `${plural(c.doneNotLive, 'issue is', 'issues are')} Done in Jira but not live, and ${plural(c.liveNotDone, 'is', 'are')} live but not Done.`
  )
}

/** Which issues came from Jira's Development summary instead of the Teamwork Graph, plus any errors. */
function sourceInfo(city, dev) {
  const keys = new Set(city.buildings.flatMap((b) => b.floors.map((f) => f.key)))
  const fallback = (dev.fallback || []).filter((k) => keys.has(k))
  return {
    ...(fallback.length ? { fromJiraDevelopmentSummary: fallback } : {}),
    ...(dev.notes?.length ? { graphErrors: dev.notes.slice(0, 3).map((n) => n.slice(0, 120)) } : {}),
  }
}

function unknownSentence(keys) {
  if (!keys.length) return ''
  return ` Skyline couldn't read the code for ${plural(keys.length, 'issue', 'issues')} (${keys.join(', ')}), so ${keys.length === 1 ? 'it is' : 'they are'} left out of these counts.`
}

function unavailableText(notes = []) {
  const why = notes[0] ? ` (${notes[0]})` : ''
  return `Skyline couldn't read pull requests and deployments from the Teamwork Graph${why}, so delivery status is unknown. Don't guess it.`
}

/** get-delivery-status: what has shipped, from pull requests and deployments in the Teamwork Graph. */
export async function deliveryStatus(payload, context) {
  try {
    const { project, needsInput } = await resolveProject(payload)
    if (needsInput) return needsInput
    const { city, base } = await loadCity(project.key)
    if (!city.totals.issues) return stamped({ project, summary: `${project.name} has no issues yet.` })
    const dev = await addDelivery(city, payload, context)
    if (!dev.available) {
      return stamped({ project, source: 'Teamwork Graph and Jira', available: false, summary: unavailableText(dev.notes), notes: dev.notes })
    }
    const rows = city.buildings.flatMap((b) => b.floors.map((f) => ({ f, b })))
    const prOut = (pr) => (pr ? { number: pr.number, title: pr.title, state: pr.status.toLowerCase(), link: pr.url || null } : null)
    const item = ({ f, b }) => {
      const d = f.codeDetail || {}
      return {
        ...floorOut(f, base, b.name),
        pullRequest: prOut(d.pullRequest),
        ...(d.deployment ? { deployment: { environment: d.deployment.environment, state: d.deployment.state.toLowerCase(), link: d.deployment.url || null } } : {}),
      }
    }
    const pick = (fn) => rows.filter(fn).map(item)
    const c = city.totals.code
    const lists = {
      doneButNotLive: pick(({ f }) => f.doneNotLive),
      liveButNotDone: pick(({ f }) => f.liveNotDone),
      openPullRequests: pick(({ f }) => f.code === 'open'),
      mergedNotLive: pick(({ f }) => f.code === 'merged'),
      live: pick(({ f }) => f.code === 'live'),
    }
    return stamped({
      project,
      source: 'Teamwork Graph (pull requests and deployments) and Jira',
      available: true,
      summary: deliverySentence(c) + unknownSentence(dev.unknown),
      counts: {
        openPullRequests: c.open,
        mergedNotLive: c.merged,
        live: c.live,
        doneButNotLive: c.doneNotLive,
        liveButNotDone: c.liveNotDone,
        noCodeLinked: rows.filter(({ f }) => f.code === 'none').length,
        couldNotRead: dev.unknown.length,
      },
      ...lists,
      couldNotRead: pick(({ f }) => f.code === 'unknown'),
      ...sourceInfo(city, dev),
      buildings: city.buildings
        .filter((b) => b.code.open || b.code.merged || b.code.live)
        .map((b) => ({ name: b.name, epic: b.key, openPullRequests: b.code.open, mergedNotLive: b.code.merged, live: b.code.live, doneButNotLive: b.code.doneNotLive })),
      notes: [
        'Live means a successful deployment to a production environment.',
        'For issues in fromJiraDevelopmentSummary, the parts the Teamwork Graph could not fill in came from Jira\'s Development summary, which has no pull request titles or links.',
        'Issues with no linked pull request or deployment are counted in noCodeLinked; that does not mean the work is missing.',
      ],
    })
  } catch (err) {
    return failure(err)
  }
}

/** comment-on-issue: posts a comment as the person chatting (Rovo asks them to confirm first). */
export async function commentOnIssue(payload) {
  const issueKey = String(payload.issueKey || '').trim().toUpperCase()
  const message = String(payload.message || '').trim()
  if (!ISSUE_KEY.test(issueKey)) return { error: `"${payload.issueKey}" doesn't look like an issue key (for example PAY-12).` }
  if (!message) return { error: 'The comment is empty.' }
  if (message.length > 2000) return { error: 'That comment is too long; keep it under 2000 characters.' }
  try {
    await jira.addComment(issueKey, message)
    const base = await jira.siteUrl()
    return { ok: true, summary: `Comment added to ${issueKey}.`, link: link(base, issueKey) }
  } catch (err) {
    return err.status === 404 ? { error: `${issueKey} doesn't exist or you can't see it.` } : failure(err)
  }
}
