/**
 * Skyline entry point: loads the project's issues, builds the city model, draws the 3D scene
 * and keeps the side panel in sync with what's selected.
 */
import { view, router, rovo } from '@forge/bridge'
import { jiraClient } from './jira.js'
import { buildCity, diffCities, summarizeBuilding } from './model.js'
import { attachDelivery, codeText, CODE_LABEL } from './devinfo.js'
import { createCityScene } from './scene.js'
import { seedSampleCity } from './seed.js'
import { SAMPLE_EPICS, SAMPLE_LOOSE } from './sample.js'
import { SKY_PRESETS, localHour } from './sky.js'
import { buildHistory, eventList, snapshotAfter, makeClock } from './timelapse.js'

const MOCK = import.meta.env.MODE === 'mock'

const $ = (id) => document.getElementById(id)
const el = (tag, cls, text) => {
  const node = document.createElement(tag)
  if (cls) node.className = cls
  if (text !== undefined) node.textContent = text
  return node
}

let jira = jiraClient
let projectKey = null
let city = null
let cloudId = null
let lastIssues = [] // the issues behind the current city, so delivery status can be re-applied
let delivery = null // Map<issueKey, {pullRequests, deployments}> from the Teamwork Graph
let deliveryBusy = false

/** Builds the city from issues, with the latest known delivery status attached. */
function cityFrom(issues) {
  const c = buildCity(issues)
  return delivery ? attachDelivery(c, delivery) : c
}
let selected = null
const scene = createCityScene($('stage'), {
  onSelect: (id) => {
    // Clicking a building flies to it; clicking empty ground returns to the whole city.
    if (id) scene.focus(id)
    else if (selected) scene.overview()
    selected = id
    renderPanel()
  },
})

/** Back to the whole city: clears the selection and flies the camera out. */
function showAllBuildings() {
  selected = null
  scene.select(null)
  scene.overview()
  renderPanel()
}
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && selected) showAllBuildings()
})

/* ---------- Overlay (loading, empty state, errors) ---------- */

function showOverlay(build) {
  const card = $('overlay-card')
  card.replaceChildren()
  build(card)
  $('overlay').classList.remove('hidden')
}
function hideOverlay() {
  $('overlay').classList.add('hidden')
}
function showLoading(text) {
  showOverlay((card) => {
    card.append(el('div', 'spinner'), el('p', null, text))
  })
}

// True while "Build a sample city" is running, so nothing reloads the page halfway through.
let seeding = false

/**
 * The empty state. The sample city is only offered for a project with no issues at all; a project
 * that has issues but nothing to draw yet (say, only epics) just gets an explanation.
 */
function showEmpty(issueCount = 0) {
  showOverlay((card) => {
    if (issueCount > 0) {
      card.append(
        el('h2', null, 'Nothing to build yet'),
        el('p', null, 'This project has epics but no stories, tasks or bugs yet. Add some work under your epics and the buildings will rise here on their own.'),
      )
      return
    }
    card.append(
      el('h2', null, 'This project has no skyline yet'),
      el('p', null, 'Skyline turns epics into buildings and issues into floors. Add some work to this project, or build a sample city to see how it looks.'),
    )
    const btn = el('button', 'btn btn-primary', 'Build a sample city')
    btn.type = 'button'
    btn.addEventListener('click', async () => {
      if (seeding) return
      seeding = true
      btn.disabled = true
      const status = el('p', 'small', 'Starting...')
      card.append(status)
      try {
        if (MOCK) await jira.seed((t) => (status.textContent = t))
        else await seedSampleCity(jira, projectKey, (t) => (status.textContent = t))
        seeding = false
        await load()
      } catch (err) {
        seeding = false
        status.textContent = `Couldn't build the sample city: ${err.message}`
        status.classList.add('error')
        btn.disabled = false
      }
    })
    const stories = SAMPLE_EPICS.reduce((n, e) => n + e.stories.length, 0) + SAMPLE_LOOSE.length
    card.append(btn, el('p', 'small', `Creates ${SAMPLE_EPICS.length} epics and ${stories} issues in this project.`))
  })
}

function showError(err) {
  showOverlay((card) => {
    card.append(el('h2', null, "Skyline couldn't load this project"), el('p', 'error', err.message))
    const retry = el('button', 'btn', 'Try again')
    retry.type = 'button'
    retry.addEventListener('click', load)
    card.append(retry)
  })
}

/* ---------- Header stats ---------- */

function renderStats() {
  const t = city.totals
  const pct = t.issues ? Math.round((t.done / t.issues) * 100) : 0
  const stat = (cls, value, label) => {
    const s = el('span', `stat ${cls}`)
    s.append(el('b', null, String(value)), document.createTextNode(label))
    return s
  }
  const items = [stat('', `${pct}%`, 'built'), stat('', t.buildings, t.buildings === 1 ? 'building' : 'buildings')]
  if (t.review) items.push(stat('review', t.review, 'in review'))
  if (t.blocked) items.push(stat('blocked', t.blocked, 'blocked'))
  if (t.atRisk) items.push(stat('risk', t.atRisk, 'at risk'))
  if (t.code?.doneNotLive) items.push(stat('notlive', t.code.doneNotLive, 'done, not live'))
  if (t.code?.live) items.push(stat('live', t.code.live, 'live'))
  $('stats').replaceChildren(...items)
}

/* ---------- Side panel ---------- */

function progressBar(cls, done, total) {
  const bar = el('div', cls)
  const fill = el('i')
  fill.style.width = `${total ? Math.round((done / total) * 100) : 0}%`
  bar.append(fill)
  return bar
}

function riskPills(floor) {
  return floor.risks.map((r) => el('span', `pill pill-${r.level}`, r.label))
}

function statusPill(floor) {
  if (floor.review) return el('span', 'pill pill-review', floor.status || 'In review')
  const label = { done: 'Done', progress: 'In progress', todo: 'To do' }[floor.state]
  return el('span', `pill pill-${floor.state}`, label)
}

function issueRow(floor) {
  const row = el('button', 'row')
  row.type = 'button'
  const top = el('div', 'row-top')
  top.append(el('span', 'row-key', floor.key), el('span', 'row-name', floor.summary))
  const sub = el('div', 'row-sub')
  sub.append(statusPill(floor), ...riskPills(floor))
  if (floor.code && floor.code !== 'none') {
    const pill = el('span', `pill pill-code-${floor.doneNotLive ? 'warn' : floor.code}`, floor.doneNotLive ? (floor.code === 'merged' ? 'Merged, not live yet' : `Not live: ${codeText(floor)}`) : codeText(floor))
    const pr = floor.codeDetail?.pullRequest
    pill.title = [CODE_LABEL[floor.code], pr?.title].filter(Boolean).join(' · ')
    sub.append(pill)
  }
  if (floor.assignee) sub.append(el('span', 'pill', floor.assignee))
  row.append(top, sub)
  row.title = `Open ${floor.key} in Jira`
  row.addEventListener('click', () => {
    if (!MOCK) router.open(`/browse/${floor.key}`)
  })
  return row
}

function renderOverview(panel) {
  const head = el('div', 'panel-head')
  head.append(el('h2', null, 'City overview'), el('p', null, 'Buildings that need attention come first. Click one to inspect it.'))
  panel.append(head)
  const rank = { blocked: 0, risk: 1, ok: 2 }
  const sorted = [...city.buildings].sort((a, b) => rank[a.health] - rank[b.health] || a.done / a.total - b.done / b.total)
  for (const b of sorted) {
    const row = el('button', 'row')
    row.type = 'button'
    const top = el('div', 'row-top')
    top.append(el('span', `dot dot-${b.health}`), el('span', 'row-name', b.name), el('span', 'row-key', `${b.done}/${b.total}`))
    row.append(top)
    const notes = []
    if (b.total && b.done === b.total) notes.push(el('span', 'pill pill-complete', 'Topped out'))
    if (b.blocked) notes.push(el('span', 'pill pill-blocked', `${b.blocked} blocked`))
    if (b.atRisk) notes.push(el('span', 'pill pill-risk', `${b.atRisk} at risk`))
    if (b.review) notes.push(el('span', 'pill pill-review', `${b.review} in review`))
    if (b.code?.doneNotLive) notes.push(el('span', 'pill pill-code-warn', `${b.code.doneNotLive} done, not live`))
    if (notes.length) {
      const sub = el('div', 'row-sub')
      sub.append(...notes)
      row.append(sub)
    }
    row.append(progressBar('mini', b.done, b.total))
    row.addEventListener('click', () => {
      selected = b.id
      scene.select(b.id)
      scene.focus(b.id)
      renderPanel()
    })
    panel.append(row)
  }
  const tips = renderTips()
  if (tips) panel.append(tips)
}

/* ---------- Tips for features that need setup ---------- */

// Shown under the overview only when they apply, so people know what else Skyline can do.
const SETUP_HELP = 'https://github.com/sunnydigital1/skyline/blob/main/SUPPORT.md'
let codeLinked = null // null until delivery status has been read; then whether any issue has linked code

function renderTips() {
  const tips = []
  if (codeLinked === false) {
    tips.push([
      'Light up shipped work',
      'Connect GitHub, Bitbucket or GitLab to Jira and use issue keys in branch names, commits or pull requests. Floors then show open pull requests, merged code and what is live in production.',
    ])
  }
  if (rovoChecked && !rovoReady) {
    tips.push(['Ask the City Planner', "Turn on Rovo for this site to chat with Skyline's agent about what's stuck, what changed and what has shipped."])
  }
  if (!tips.length) return null
  const box = el('div', 'tips')
  box.append(el('h3', null, 'Get more from Skyline'))
  for (const [title, text] of tips) {
    const tip = el('div', 'tip')
    tip.append(el('strong', null, title), el('p', null, text))
    box.append(tip)
  }
  const how = el('button', 'tip-link', 'How to set this up')
  how.type = 'button'
  how.addEventListener('click', () => router.open(SETUP_HELP).catch(() => {}))
  box.append(how)
  return box
}

/* ---------- City Planner (Rovo agent) ---------- */

// The agent is defined in this app's manifest (rovo:agent "city-planner"). The buttons only show
// when Rovo is switched on for the site.
const PLANNER = { type: 'forge', agentKey: 'city-planner', agentName: 'City Planner' }
let rovoReady = false
let rovoChecked = false

async function setupPlanner() {
  try {
    rovoReady = await rovo.isEnabled()
  } catch {
    rovoReady = false
  }
  rovoChecked = true
  $('ask-planner').hidden = !rovoReady
  $('ask-planner').addEventListener('click', () => askPlanner(`How is the ${projectKey} project doing? Which buildings need attention?`))
  renderPanel()
}

function askPlanner(prompt) {
  rovo.open({ ...PLANNER, prompt }).catch((err) => {
    console.error(err)
    toast({ cls: 'blocked', title: "Couldn't open the City Planner", sub: err.message })
  })
}

function summaryCard(b) {
  const card = el('div', 'summary')
  card.append(el('div', 'summary-title', 'What’s happening'))
  const list = el('ul')
  for (const line of summarizeBuilding(b)) {
    const li = el('li', `tone-${line.tone}`)
    li.append(el('i'), el('span', null, line.text))
    list.append(li)
  }
  card.append(list)
  if (rovoReady) {
    const ask = el('button', 'ask-btn', 'Ask the City Planner about this building')
    ask.type = 'button'
    const which = b.key ? `the ${b.name} building (epic ${b.key})` : 'the Unplanned lot (issues without an epic)'
    ask.addEventListener('click', () => askPlanner(`Give me a report on ${which} in project ${projectKey}. What's stuck and what should we do next?`))
    card.append(ask)
  }
  return card
}

function renderBuilding(panel, b) {
  const head = el('div', 'panel-head')
  const back = el('button', 'back', '← All buildings')
  back.type = 'button'
  back.addEventListener('click', showAllBuildings)
  const pct = Math.round((b.done / b.total) * 100)
  head.append(back, el('h2', null, b.name), el('p', null, `${b.key ? `${b.key} · ` : ''}${b.done} of ${b.total} done (${pct}%)`))
  if (b.done === b.total) head.append(el('span', 'pill pill-complete', 'Topped out: every floor is done'))
  head.append(progressBar('progress', b.done, b.total))
  panel.append(head)
  panel.append(summaryCard(b))

  const groups = [
    ['Needs attention', b.floors.filter((f) => f.level !== 'ok')],
    ['In review', b.floors.filter((f) => f.level === 'ok' && f.review)],
    ['In progress', b.floors.filter((f) => f.level === 'ok' && f.state === 'progress' && !f.review)],
    ['To do', b.floors.filter((f) => f.level === 'ok' && f.state === 'todo')],
    ['Done', b.floors.filter((f) => f.state === 'done')],
  ]
  for (const [title, floors] of groups) {
    if (!floors.length) continue
    panel.append(el('div', 'section', `${title} (${floors.length})`))
    floors.forEach((f) => panel.append(issueRow(f)))
  }
}

function renderPanel() {
  const panel = $('panel')
  const scroll = panel.scrollTop
  panel.replaceChildren()
  if (!city) return
  const b = city.buildings.find((x) => x.id === selected)
  if (b) renderBuilding(panel, b)
  else renderOverview(panel)
  panel.scrollTop = scroll
}

/* ---------- Live updates ---------- */

// While the page is open (and visible), Skyline asks Jira every few seconds whether anything in
// the project changed. Only when it has does it fetch the issues again and animate the difference.
const LIVE_EVERY_MS = 10 * 1000
let fingerprint = null
let checking = false

function setLive(ok) {
  $('live').classList.toggle('error', !ok)
  $('live-text').textContent = ok ? 'Live' : 'Reconnecting'
}

const TOAST_TEXT = {
  done: 'done',
  started: 'started',
  review: 'moved to review',
  pr: 'has an open pull request',
  merged: 'was merged (not live yet)',
  live: 'is live in production',
  reopened: 'reopened',
  added: 'added',
  blocked: 'is blocked',
  risk: 'is at risk',
  cleared: 'is back on track',
  moved: 'moved',
}

function toast({ cls, title, sub, buildingId, ms = 7000 }) {
  const box = $('toasts')
  const t = el('button', `toast toast-${cls}`)
  t.type = 'button'
  const text = el('span')
  text.append(el('b', null, title))
  if (sub) text.append(el('small', null, sub))
  t.append(el('span', 'tdot'), text)
  t.addEventListener('click', () => {
    if (!buildingId) return
    selected = buildingId
    scene.select(buildingId)
    scene.focus(buildingId)
    renderPanel()
  })
  box.append(t)
  while (box.children.length > 5) box.firstElementChild.remove()
  setTimeout(() => {
    t.classList.add('leaving')
    setTimeout(() => t.remove(), 450)
  }, ms)
}

function announce(diff) {
  for (const b of diff.completed) {
    toast({ cls: 'complete', title: `${b.name} topped out`, sub: 'Every floor is done', buildingId: b.id, ms: 11000 })
  }
  const shown = diff.changes.length > 4 ? diff.changes.slice(0, 3) : diff.changes
  for (const c of shown) {
    toast({ cls: c.kind, title: `${c.key} ${TOAST_TEXT[c.kind]}`, sub: `${c.summary} · ${c.building}`, buildingId: c.buildingId })
  }
  if (shown.length < diff.changes.length) {
    toast({ cls: 'added', title: `${diff.changes.length - shown.length} more changes`, sub: 'The city has been updated' })
  }
}

async function checkForChanges() {
  if (checking || !city || document.hidden || tl.on || seeding) return
  checking = true
  try {
    const fp = await jira.fingerprint(projectKey)
    setLive(true)
    if (fp === fingerprint) return
    const issues = await jira.issues(projectKey)
    lastIssues = issues
    const next = cityFrom(issues)
    fingerprint = fp
    // Going from an empty project to a city (or back) uses the normal full load.
    if (!city.buildings.length || !next.buildings.length) {
      await load()
      return
    }
    const diff = diffCities(city, next)
    city = next
    if (!diff.any && !diff.completed.length) return
    if (selected && !city.buildings.some((b) => b.id === selected)) selected = null
    scene.setCity(city, { live: true, diff })
    renderStats()
    renderPanel()
    announce(diff)
  } catch (err) {
    console.warn('Live update failed', err)
    setLive(false)
  } finally {
    checking = false
  }
}

function setupLegend() {
  const btn = $('legend-more')
  btn.addEventListener('click', () => {
    const open = $('legend').classList.toggle('open')
    btn.textContent = open ? 'Less' : 'What am I looking at?'
    btn.setAttribute('aria-expanded', String(open))
  })
}

function setupLive() {
  setInterval(checkForChanges, LIVE_EVERY_MS)
  // Code status lives in GitHub/Bitbucket/GitLab, not in the issue, so it has its own check.
  setInterval(refreshDelivery, 45 * 1000)
  // Coming back to the tab after moving work elsewhere: check straight away.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return
    checkForChanges()
    refreshDelivery()
  })
}

/* ---------- Time of day ---------- */

// "Live" follows the viewer's own clock, so New York and California see different skies.
let skyMode = 'live'

function formatHour(hour) {
  const h = Math.floor(hour)
  const m = Math.round((hour - h) * 60)
  const d = new Date()
  d.setHours(h, m === 60 ? 59 : m, 0, 0)
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function updateSky() {
  const preset = SKY_PRESETS.find((p) => p.id === skyMode)
  const hour = preset?.hour ?? localHour()
  if (tl.on) return
  const look = scene.setTime(hour)
  $('sky-text').textContent = skyMode === 'live' ? `${look.name} · ${formatHour(hour)} your time` : look.name
  $('sky-dot').classList.toggle('night', look.sunI < 0.7)
}

function setupSky() {
  const select = $('sky-mode')
  for (const p of SKY_PRESETS) {
    const option = el('option', null, p.label)
    option.value = p.id
    select.append(option)
  }
  // Allows ?hour=18 links for demos and screenshots.
  const forced = Number(new URLSearchParams(location.search).get('hour'))
  if (MOCK && Number.isFinite(forced) && new URLSearchParams(location.search).has('hour')) {
    SKY_PRESETS.push({ id: 'forced', label: 'Preview', hour: forced })
    select.append(Object.assign(el('option', null, 'Preview'), { value: 'forced' }))
    skyMode = 'forced'
    select.value = 'forced'
  }
  select.addEventListener('change', () => {
    skyMode = select.value
    updateSky()
  })
  updateSky()
  setInterval(() => skyMode === 'live' && updateSky(), 60 * 1000)
}

/* ---------- Timelapse ---------- */

// Replays the project's history: the city starts empty and builds itself as issues are created,
// started and finished. The sky runs through a day every few seconds while it plays.
const tl = { on: false, playing: false, p: 0, speed: 1, seconds: 24, issues: null, events: [], clock: null, index: -1, skyHours: 0, raf: 0 }

// The sky shows the replayed moment's time of day in the viewer's own timezone (like live mode).
// Hours are counted continuously so the sky can ease forward instead of jumping.
function localHoursAt(t) {
  return t / 3600000 - new Date(t).getTimezoneOffset() / 60
}
const SKY_EASE = 7 // fastest the sky moves, in hours per second of playback at 1x

function moveSky(t, dt, snap = false) {
  const target = localHoursAt(t)
  let gap = target - tl.skyHours
  if (snap || gap < 0) tl.skyHours = target
  else {
    // A long quiet stretch would spin the sky through day after day; skip whole days instead,
    // then ease into the right hour.
    if (gap > 24) tl.skyHours += Math.floor(gap / 24) * 24
    gap = target - tl.skyHours
    tl.skyHours += Math.min(gap, dt * SKY_EASE * tl.speed)
  }
  scene.setTime(((tl.skyHours % 24) + 24) % 24)
}

function formatWhen(t) {
  const d = new Date(t)
  const span = tl.clock.end - tl.clock.start
  if (span > 3 * 86400000) return d.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric' })
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/** Activity histogram behind the scrubber: taller marks where more happened. */
function drawTicks() {
  const canvas = $('tl-ticks')
  const w = canvas.clientWidth || 400
  const h = canvas.clientHeight || 22
  canvas.width = w * 2
  canvas.height = h * 2
  const ctx = canvas.getContext('2d')
  ctx.scale(2, 2)
  const bins = Math.max(20, Math.floor(w / 4))
  const counts = new Array(bins).fill(0)
  for (const p of tl.clock.positions) counts[Math.min(bins - 1, Math.floor(p * bins))]++
  const max = Math.max(1, ...counts)
  ctx.fillStyle = 'rgba(12, 102, 228, 0.35)'
  counts.forEach((c, i) => {
    if (!c) return
    const bh = 3 + (c / max) * (h - 5)
    ctx.fillRect((i / bins) * w + 0.5, h - bh, Math.max(1.5, w / bins - 1.5), bh)
  })
}

let tickerTimer = 0
function ticker(html) {
  const el2 = $('tl-ticker')
  el2.replaceChildren(...html)
  el2.classList.add('show')
  clearTimeout(tickerTimer)
  tickerTimer = setTimeout(() => el2.classList.remove('show'), 1800)
}

/** Shows the city as it was at playback position p (0 to 1). */
function renderAt(p, force = false) {
  const t = tl.clock.timeAt(p)
  $('tl-date').textContent = formatWhen(t)
  $('tl-range').value = String(Math.round(p * 1000))
  const index = tl.clock.countAt(p)
  // Only touch the city when an event happened (or at the very end, to land exactly on today).
  if (index === tl.index && !(force && p >= 1)) return
  tl.index = index
  const next = buildCity(snapshotAfter(tl.issues, tl.events, index), p >= 1 ? Date.now() : t)
  const diff = diffCities(city, next)
  city = next
  scene.setCity(city, { live: true, diff, holdSlots: true })
  if (city.buildings.length) renderStats()
  else $('stats').replaceChildren()
  renderPanel()
  const latest = [...diff.changes].reverse().find((c) => c.kind === 'done' || c.kind === 'started' || c.kind === 'added')
  if (diff.completed.length) {
    const b = diff.completed[diff.completed.length - 1]
    ticker([el('b', null, `${b.name} topped out`), document.createTextNode(' · every floor done')])
  } else if (latest) {
    ticker([el('b', null, `${latest.key} ${TOAST_TEXT[latest.kind]}`), document.createTextNode(` · ${latest.building}`)])
  }
}

function setPlaying(on) {
  tl.playing = on
  const btn = $('tl-play')
  btn.textContent = on ? '❚❚' : tl.p >= 1 ? '↺' : '▶'
  btn.setAttribute('aria-label', on ? 'Pause' : tl.p >= 1 ? 'Replay' : 'Play')
}

function playbackLoop() {
  let last = performance.now()
  const step = (now) => {
    tl.raf = requestAnimationFrame(step)
    const dt = Math.min(0.1, (now - last) / 1000)
    last = now
    if (!tl.playing) return
    tl.p = Math.min(1, tl.p + (dt * tl.speed) / tl.seconds)
    renderAt(tl.p, tl.p >= 1)
    moveSky(tl.clock.timeAt(tl.p), dt)
    if (tl.p >= 1) setPlaying(false)
  }
  tl.raf = requestAnimationFrame(step)
}

async function startTimelapse() {
  if (tl.on || !city?.buildings.length) return
  const btn = $('timelapse')
  btn.disabled = true
  btn.textContent = 'Loading history…'
  try {
    const issues = await jira.issues(projectKey)
    let changelogs = null
    let categoryOf = () => null
    try {
      ;[categoryOf, changelogs] = await Promise.all([jira.statusCategories(), jira.statusChangelogs(issues)])
    } catch (err) {
      console.warn('Changelog unavailable, replaying from issue dates instead', err)
    }
    tl.issues = issues
    tl.events = eventList(buildHistory(issues, changelogs, categoryOf))
    tl.clock = makeClock(tl.events)
    // About a third of a second per event at 1x, within reason.
    tl.seconds = Math.min(45, Math.max(18, tl.events.length * 0.3))
    Object.assign(tl, { on: true, p: 0, index: -1 })
    moveSky(tl.clock.timeAt(0), 0, true)
    selected = null
    scene.select(null)
    $('toasts').replaceChildren()
    document.querySelector('.app').classList.add('replaying')
    $('timeline').classList.remove('hidden')
    $('sky-text').textContent = 'Timelapse'
    btn.classList.add('active')
    drawTicks()
    scene.setOrbit(true, 0.7)
    renderAt(0, true)
    playbackLoop()
    setPlaying(true)
  } catch (err) {
    console.error(err)
    toast({ cls: 'blocked', title: "Couldn't load the project's history", sub: err.message })
  } finally {
    btn.disabled = false
    btn.textContent = 'Timelapse'
  }
}

function stopTimelapse() {
  if (!tl.on) return
  cancelAnimationFrame(tl.raf)
  tl.on = false
  setPlaying(false)
  $('timeline').classList.add('hidden')
  document.querySelector('.app').classList.remove('replaying')
  $('timelapse').classList.remove('active')
  // Back to the city as it is now.
  lastIssues = tl.issues
  const next = cityFrom(tl.issues)
  const diff = diffCities(city, next)
  city = next
  scene.setCity(city, { live: true, diff })
  scene.setOrbit(true)
  renderStats()
  renderPanel()
  updateSky()
  checkForChanges()
}

function setupTimelapse() {
  $('timelapse').addEventListener('click', () => (tl.on ? stopTimelapse() : startTimelapse()))
  $('tl-exit').addEventListener('click', stopTimelapse)
  $('tl-play').addEventListener('click', () => {
    if (tl.p >= 1) {
      tl.p = 0
      tl.index = -1
      renderAt(0, true)
      moveSky(tl.clock.timeAt(0), 0, true)
    }
    setPlaying(!tl.playing)
  })
  $('tl-range').addEventListener('input', (ev) => {
    tl.p = Number(ev.target.value) / 1000
    setPlaying(false)
    renderAt(tl.p, true)
    moveSky(tl.clock.timeAt(tl.p), 0, true)
  })
  $('tl-speed').addEventListener('change', (ev) => (tl.speed = Number(ev.target.value)))
}

/* ---------- Loading ---------- */

async function load() {
  showLoading('Surveying the city')
  try {
    // Take the fingerprint first, so a change made while issues load is caught on the next check.
    fingerprint = await jira.fingerprint(projectKey).catch(() => null)
    const issues = await jira.issues(projectKey)
    lastIssues = issues
    city = cityFrom(issues)
    if (!city.buildings.length) {
      scene.setCity(city)
      $('stats').replaceChildren()
      renderPanel()
      showEmpty(issues.length)
      return
    }
    scene.setCity(city)
    renderStats()
    renderPanel()
    hideOverlay()
    refreshDelivery()
  } catch (err) {
    console.error(err)
    showError(err)
  }
}

/**
 * Reads pull requests and deployments for every floor from the Teamwork Graph and applies them.
 * The first time, the city just updates quietly; after that, changes flash and get a notice
 * ("PAY-181 is live in production"). If the graph can't be read, the city stays as it was.
 */
async function refreshDelivery() {
  if (!city?.buildings.length || tl.on || seeding || deliveryBusy || document.hidden) return
  deliveryBusy = true
  try {
    const floors = city.buildings.flatMap((b) => b.floors.map((f) => ({ key: f.key, id: f.id })))
    const res = await jira.delivery(floors, cloudId)
    if (res.unknown?.length) console.warn(`Teamwork Graph: couldn't read ${res.unknown.length} issue(s)`, res.unknown, res.notes)
    if (!res.byKey.size) return
    const first = !delivery
    // An issue the graph couldn't read this time keeps what we last knew, so lights don't flicker.
    for (const k of res.unknown || []) if (delivery?.has(k)) res.byKey.set(k, delivery.get(k))
    delivery = res.byKey
    const next = cityFrom(lastIssues)
    const c = next.totals.code || {}
    codeLinked = (c.open || 0) + (c.merged || 0) + (c.live || 0) > 0
    const diff = diffCities(city, next)
    city = next
    scene.setCity(city, { live: true, diff: first ? null : diff })
    renderStats()
    renderPanel()
    if (!first) announce(diff)
  } catch (err) {
    console.warn('Teamwork Graph: delivery status unavailable', err)
  } finally {
    deliveryBusy = false
  }
}

async function init() {
  if (MOCK) {
    const { createMockClient } = await import('./mock.js')
    const params = new URLSearchParams(location.search)
    jira = createMockClient({ empty: params.has('empty'), demo: params.has('demo'), burst: params.has('burst'), nocode: params.has('nocode') })
    projectKey = 'PAY'
    cloudId = 'sample-cloud'
    $('project-name').textContent = 'Payments App (sample data)'
  } else {
    const context = await view.getContext()
    cloudId = context.cloudId
    const project = context.extension?.project || {}
    projectKey = project.key
    $('project-name').textContent = project.key || 'Unknown project'
    // Show the friendly project name once we have it.
    jira.project(projectKey).then((p) => ($('project-name').textContent = p.name)).catch(() => {})
  }
  $('refresh').addEventListener('click', () => {
    stopTimelapse()
    load()
  })
  setupTimelapse()
  setupLegend()
  setupPlanner()
  setupSky()
  await load()
  setupLive()
}

init().catch(showError)
