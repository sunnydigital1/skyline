// Runs Forge's own manifest validator (the check `forge deploy` runs) without needing a login.
// Usage: npm run lint:manifest
const { validate } = require('@forge/manifest')

validate(false).then((result) => {
  const issues = (result.errors || []).filter(Boolean)
  console.log(result.success ? 'manifest.yml is valid' : `manifest.yml has ${issues.length} issue(s):`)
  for (const e of issues) console.log(`  ${e.level || 'error'} line ${e.line ?? '?'}:${e.column ?? '?'} ${e.message}`)
  process.exit(result.success ? 0 : 1)
})
