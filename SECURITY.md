# Security policy

Skyline for Jira is maintained by Sunny Digital, an independent developer.

## Reporting a vulnerability

Please email **sunnyp1234.sp+skyline@gmail.com** with:

- what you found and where (Jira page, Rovo agent, MCP tool)
- steps to reproduce it
- the impact you think it has

Please don't open a public GitHub issue for security problems.

You'll get a reply within 3 business days. Confirmed issues are fixed and
deployed as quickly as possible, normally within 30 days, or sooner for
anything serious. You'll be told when the fix is live, and credited if you
want to be.

## Supported versions

Only the current version on the Atlassian Marketplace is supported. Forge
updates every installation automatically, so there are no older versions to
patch.

## How Skyline handles data

- It runs entirely on Atlassian Forge and declares no external network
  access, so Jira data never leaves Atlassian.
- It stores nothing: no database, no Forge storage. It reads Jira each time
  the page loads.
- It reads Jira as the signed-in user, so people only see what their Jira
  permissions allow.
- It never asks for API tokens, personal access tokens or passwords.
- The server code writes no logs.

More detail is in [PRIVACY.md](PRIVACY.md).
