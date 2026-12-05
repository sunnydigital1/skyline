/**
 * "Build a sample city": creates the sample team's epics and issues in an empty Jira project,
 * spreads them across the project's teammates, moves some of them to In Progress, In Review and
 * Done, and adds due dates and "blocks" links.
 *
 * Everything runs as the signed-in user through requestJira, so it only works where that
 * user can create issues. It never touches existing issues.
 */
import { SAMPLE_EPICS, SAMPLE_LOOSE } from './sample.js'

function dateIn(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)
}

/** Picks the project's issue type ids for epics, stories and bugs, with sensible fallbacks. */
function pickTypes(project) {
  const types = (project.issueTypes || []).filter((t) => !t.subtask)
  const byName = (n) => types.find((t) => t.name.toLowerCase() === n)
  const epic = types.find((t) => t.hierarchyLevel === 1) || byName('epic')
  const standard = types.filter((t) => (t.hierarchyLevel ?? 0) === 0)
  const story = byName('story') || byName('task') || standard[0]
  const bug = byName('bug') || story
  if (!epic || !story) throw new Error('This project needs Epic and Story (or Task) issue types.')
  return { epic, story, bug }
}

/**
 * Creates issues in batches of up to 50 with the bulk endpoint. If Jira rejects optional
 * fields (for example, priority is not on this project's screen), it retries each failed
 * issue with just the basics.
 */
async function createMany(jira, issueUpdates) {
  const created = new Array(issueUpdates.length)
  for (let start = 0; start < issueUpdates.length; start += 50) {
    const batch = issueUpdates.slice(start, start + 50)
    const res = await jira.json('/rest/api/3/issue/bulk', {
      method: 'POST',
      body: JSON.stringify({ issueUpdates: batch }),
    })
    // Successful issues come back in request order, skipping failed elements.
    const failed = new Set((res.errors || []).map((e) => e.failedElementNumber))
    let ok = 0
    batch.forEach((_, i) => {
      if (!failed.has(i)) created[start + i] = res.issues[ok++]
    })
    for (const i of failed) {
      const fields = { ...batch[i].fields }
      delete fields.priority
      delete fields.duedate
      delete fields.assignee
      created[start + i] = await jira.json('/rest/api/3/issue', { method: 'POST', body: JSON.stringify({ fields }) })
    }
  }
  return created
}

/**
 * Up to six real teammates who can be assigned work in this project (no bots or app accounts),
 * so the sample city has owners. Returns [] if the list can't be read; issues stay unassigned.
 */
async function pickTeam(jira, projectKey) {
  try {
    const users = await jira.json(`/rest/api/3/user/assignable/search?project=${encodeURIComponent(projectKey)}&maxResults=50`)
    return (users || [])
      .filter((u) => u.active !== false && (u.accountType || 'atlassian') === 'atlassian' && !/bot\b|-bot|automation/i.test(u.displayName || ''))
      .sort((a, b) => (a.displayName || '').localeCompare(b.displayName || ''))
      .slice(0, 6)
  } catch (err) {
    console.warn('Could not read teammates; the sample issues will be unassigned.', err)
    return []
  }
}

const REVIEW = /review|\bqa\b|test|verif|approv/i

/**
 * Moves an issue to 'progress', 'review' or 'done'. "In progress" and "in review" statuses share a
 * Jira category, so the status name tells them apart. If a workflow can't go straight to review,
 * the issue goes to In Progress first. Returns false when no matching status exists.
 */
async function moveTo(jira, key, target, retry = true) {
  const { transitions = [] } = await jira.json(`/rest/api/3/issue/${key}/transitions`)
  const inCategory = (cat) => transitions.filter((x) => x.to?.statusCategory?.key === cat)
  let t
  if (target === 'done') t = inCategory('done')[0]
  else if (target === 'review') t = inCategory('indeterminate').find((x) => REVIEW.test(x.to?.name || ''))
  else t = inCategory('indeterminate').find((x) => !REVIEW.test(x.to?.name || '')) || inCategory('indeterminate')[0]
  if (!t) {
    // Workflow can't reach review from here: go to In Progress, then try review once more.
    if (target === 'review' && retry && (await moveTo(jira, key, 'progress'))) {
      await moveTo(jira, key, 'review', false)
      return true
    }
    return false
  }
  await jira.json(`/rest/api/3/issue/${key}/transitions`, { method: 'POST', body: JSON.stringify({ transition: { id: t.id } }) })
  return true
}

export async function seedSampleCity(jira, projectKey, onProgress = () => {}) {
  onProgress('Reading project settings...')
  // Only ever build into an empty project, so a repeated click can't make a second copy.
  const existing = await jira.json('/rest/api/3/search/jql', {
    method: 'POST',
    body: JSON.stringify({ jql: `project = "${projectKey}"`, fields: ['summary'], maxResults: 1 }),
  })
  if ((existing.issues || []).length) throw new Error('This project already has issues. The sample city only builds in an empty project.')
  const project = await jira.project(projectKey)
  const types = pickTypes(project)
  const base = { project: { id: project.id } }
  const team = await pickTeam(jira, projectKey)

  onProgress('Laying out districts...')
  const epics = await createMany(
    jira,
    SAMPLE_EPICS.map((e) => ({ fields: { ...base, issuetype: { id: types.epic.id }, summary: e.summary } })),
  )

  const specs = []
  SAMPLE_EPICS.forEach((e, i) => e.stories.forEach((s) => specs.push({ ...s, parent: epics[i].key })))
  SAMPLE_LOOSE.forEach((s) => specs.push({ ...s }))

  onProgress(`Raising ${specs.length} floors...`)
  const children = await createMany(
    jira,
    specs.map((s) => {
      const fields = {
        ...base,
        issuetype: { id: (s.type === 'Bug' ? types.bug : types.story).id },
        summary: s.summary,
      }
      if (s.parent) fields.parent = { key: s.parent }
      if (team.length) fields.assignee = { accountId: team[specs.indexOf(s) % team.length].accountId }
      if (s.priority) fields.priority = { name: s.priority }
      if (s.due !== undefined) fields.duedate = dateIn(s.due)
      return { fields }
    }),
  )
  const keyBySummary = new Map(specs.map((s, i) => [s.summary, children[i].key]))

  let moved = 0
  let started = 0
  const toMove = specs.filter((s) => s.status !== 'todo').length
  for (let i = 0; i < specs.length; i++) {
    const s = specs[i]
    if (s.status === 'todo') continue
    onProgress(`Finishing floors (${++moved}/${toMove})...`)
    // Every other piece of work in progress waits on review, if the workflow has a review status.
    const target = s.status === 'done' ? 'done' : started++ % 2 === 1 ? 'review' : 'progress'
    await moveTo(jira, children[i].key, target)
  }
  // Epics with work under way are themselves In Progress.
  for (const e of epics) await moveTo(jira, e.key, 'progress').catch(() => false)

  onProgress('Connecting blockers...')
  for (const s of specs) {
    if (!s.blockedBy) continue
    // In Jira's link API the outward side "blocks" and the inward side "is blocked by".
    await jira
      .json('/rest/api/3/issueLink', {
        method: 'POST',
        body: JSON.stringify({
          type: { name: 'Blocks' },
          outwardIssue: { key: keyBySummary.get(s.blockedBy) },
          inwardIssue: { key: keyBySummary.get(s.summary) },
        }),
      })
      .catch(() => null) // a project without the Blocks link type still gets a city
  }
  onProgress('Done')
}
