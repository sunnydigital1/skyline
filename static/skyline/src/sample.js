/**
 * The sample city: a small payments team mid-sprint.
 *
 * Used two ways:
 *  1. "Build a sample city" creates these as real Jira issues in an empty project (see seed.js).
 *  2. Local development renders them without Jira (see mock.js).
 *
 * status:   'todo' | 'progress' | 'done'
 * due:      days from today (negative = already overdue), optional
 * blockedBy: summary of another story in the sample that blocks this one, optional
 */
export const SAMPLE_EPICS = [
  {
    summary: 'Checkout redesign',
    stories: [
      { summary: 'New one-page checkout layout', status: 'done' },
      { summary: 'Address autocomplete', status: 'done' },
      { summary: 'Saved cards on checkout', status: 'done' },
      { summary: 'Order summary sidebar', status: 'done' },
      { summary: 'Guest checkout flow', status: 'progress' },
      { summary: 'Checkout accessibility pass', status: 'todo' },
      { summary: 'Checkout analytics events', status: 'todo' },
    ],
  },
  {
    summary: 'Payments API v2',
    stories: [
      { summary: 'Versioned /v2/charges endpoint', status: 'done' },
      { summary: 'Idempotency keys for charges', status: 'progress' },
      { summary: 'Sandbox credentials from payment vendor', status: 'progress', due: -2 },
      { summary: 'Migrate partners to v2', status: 'todo', blockedBy: 'Sandbox credentials from payment vendor' },
      { summary: 'v2 rate limiting', status: 'todo' },
    ],
  },
  {
    summary: 'Refunds',
    stories: [
      { summary: 'Full refunds from the dashboard', status: 'done' },
      { summary: 'Partial refunds', status: 'done' },
      { summary: 'Refund reason codes', status: 'done' },
      { summary: 'Refund email receipts', status: 'done' },
      { summary: 'Bulk refunds CSV', status: 'progress' },
      { summary: 'Refund audit log', status: 'todo' },
    ],
  },
  {
    summary: 'Auth and SSO',
    stories: [
      { summary: 'SAML single sign-on', status: 'done' },
      { summary: 'Session timeout settings', status: 'done' },
      { summary: 'Token refresh fails after 24 hours', type: 'Bug', priority: 'Highest', status: 'progress' },
      { summary: 'Security review sign-off', status: 'todo', due: -1 },
      { summary: 'MFA enrollment screen', status: 'todo', blockedBy: 'Security review sign-off' },
    ],
  },
  {
    summary: 'Fraud rules',
    stories: [
      { summary: 'Velocity rule engine', status: 'done' },
      { summary: 'Rule editor UI', status: 'progress' },
      { summary: 'Rule simulation on past orders', status: 'todo' },
      { summary: 'Chargeback alerts', status: 'todo' },
    ],
  },
  {
    summary: 'Webhooks',
    stories: [
      { summary: 'Webhook delivery retries', status: 'done' },
      { summary: 'Signed webhook payloads', status: 'done' },
      { summary: 'Webhook event log', status: 'done' },
      { summary: 'Replay failed events', status: 'progress' },
      { summary: 'Webhook docs refresh', status: 'todo' },
    ],
  },
  {
    summary: 'Mobile SDK',
    stories: [
      { summary: 'iOS card form component', status: 'done' },
      { summary: 'Android card form component', status: 'progress' },
      { summary: 'Apple Pay support', status: 'todo', due: 6 },
      { summary: 'SDK crashes on Android 12 rotation', type: 'Bug', priority: 'High', status: 'todo' },
    ],
  },
  {
    summary: 'Reporting',
    stories: [
      { summary: 'Daily settlement report', status: 'done' },
      { summary: 'Payout reconciliation export', status: 'done' },
      { summary: 'Revenue dashboard', status: 'progress' },
      { summary: 'Scheduled report emails', status: 'todo' },
    ],
  },
]

/** Issues outside any epic: they become the "Unplanned" lot. */
export const SAMPLE_LOOSE = [
  { summary: 'Upgrade Node runtime', status: 'done' },
  { summary: 'Flaky checkout end-to-end test', type: 'Bug', priority: 'Medium', status: 'todo' },
]
