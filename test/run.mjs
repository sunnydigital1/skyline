// Calls each City Planner action the way Rovo would and prints what the agent would see.
const actions = await import('../src/planner/actions.js')
const { comments, graph } = await import('@forge/api')
const ctx = { installContext: 'ari:cloud:jira::site/11111111-2222-3333-4444-555555555555' }
const show = (title, out) => console.log(`\n=== ${title}\n${JSON.stringify(out, null, 1).slice(0, 1400)}`)

show('overview (no project given: two projects, so it should ask)', await actions.cityOverview({}))
show('overview PAY', await actions.cityOverview({ projectKey: 'PAY' }))
show('overview by name "payments"', (await actions.cityOverview({ projectKey: 'payments' })).summary)
show('building by name', await actions.buildingReport({ projectKey: 'PAY', building: 'payments api v2' }))
show('building by epic key from issue context', (await actions.buildingReport({ building: 'PAY-1', context: { jira: { issueKey: 'PAY-5' } } })).summary)
show('building not found', await actions.buildingReport({ projectKey: 'PAY', building: 'Spaceport' }))
show('recent changes 14 days', await actions.recentChanges({ projectKey: 'PAY', days: 14 }))
show('blockers', await actions.findBlockers({ projectKey: 'PAY' }))
show('delivery status', await actions.deliveryStatus({ projectKey: 'PAY' }, ctx))
show('overview delivery block', (await actions.cityOverview({ projectKey: 'PAY' }, ctx)).delivery)
show('building with code', (await actions.buildingReport({ projectKey: 'PAY', building: 'payments api v2' }, ctx)).summary)
console.log('graph operation names used:', [...new Set(graph.calls.map((c) => c.operationName))])
graph.mode = 'errors'
show('delivery when the graph refuses', await actions.deliveryStatus({ projectKey: 'PAY' }, ctx))
show('overview still works when the graph refuses', (await actions.cityOverview({ projectKey: 'PAY' }, ctx)).delivery)
graph.mode = 'empty'
show('delivery when rate limited (empty + error)', (await actions.deliveryStatus({ projectKey: 'PAY' }, ctx)).summary)
graph.mode = 'ok'
show('delivery with no site id', (await actions.deliveryStatus({ projectKey: 'PAY' })).summary)
show('comment', await actions.commentOnIssue({ issueKey: 'pay-12', message: 'Hi Priya, any update on the sandbox credentials? PAY-13 is waiting on this.' }))
show('comment bad key', await actions.commentOnIssue({ issueKey: 'twelve', message: 'x' }))
show('comment missing issue', await actions.commentOnIssue({ issueKey: 'PAY-999', message: 'x' }))
console.log('\ncomments posted:', JSON.stringify(comments))
