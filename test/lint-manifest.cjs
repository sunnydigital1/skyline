// Runs Forge's own manifest validator (the check `forge deploy` runs) without needing a login,
// plus the limits Forge only warns about at deploy time.
// Usage: npm run lint:manifest
const fs = require('node:fs')
const { validate } = require('@forge/manifest')
const yaml = require('yaml')

function extraChecks() {
  const m = yaml.parse(fs.readFileSync('manifest.yml', 'utf8'))
  const problems = []
  const mods = m.modules || {}
  if (mods['rovo:mcp'] || mods['rovo:skill']) {
    const r = m.app?.rovo
    // Required by Forge from 5 Jan 2027, but Forge CLI 16.1 / @forge/manifest 13.10 still reject
    // the field. Add it once a CLI release accepts it; until then this is only a reminder.
    if (!r) console.log('  reminder: add app.rovo (tag, description, keywords) once the Forge CLI accepts it, before 5 Jan 2027')
    else {
      if (!r.tag || r.tag.length > 8) problems.push(`app.rovo.tag must be 1-8 characters (is ${r.tag?.length ?? 0})`)
      if (!r.description || r.description.length > 100) problems.push(`app.rovo.description must be 1-100 characters (is ${r.description?.length ?? 0})`)
      const kw = (r.keywords || []).join('').length
      if (!r.keywords?.length || kw > 50) problems.push(`app.rovo.keywords must be set and total at most 50 characters (is ${kw})`)
    }
  }
  for (const a of mods.action || []) {
    if ((a.description || '').length > 255) problems.push(`action ${a.key}: description is ${a.description.length} characters (max 255)`)
  }
  for (const x of mods['rovo:mcp'] || []) if ((x.name || '').length > 30) problems.push(`rovo:mcp ${x.key}: name is over 30 characters`)
  return problems
}

validate(false).then((result) => {
  const issues = (result.errors || []).filter(Boolean)
  const extra = extraChecks()
  const ok = result.success && !extra.length
  console.log(ok ? 'manifest.yml is valid' : `manifest.yml has ${issues.length + extra.length} issue(s):`)
  for (const e of issues) console.log(`  ${e.level || 'error'} line ${e.line ?? '?'}:${e.column ?? '?'} ${e.message}`)
  for (const e of extra) console.log(`  error ${e}`)
  process.exit(ok ? 0 : 1)
})
