# Skyline support

Need help, found a bug, or have an idea? Open an issue: https://github.com/sunnydigital1/skyline/issues

Please include:

- What you were doing and what you expected to happen
- What happened instead (a screenshot helps)
- Your Jira site type (Cloud) and whether Rovo is turned on

Please don't include personal data or anything confidential from your Jira site in a public issue.

## Common questions

**The city is empty.** Skyline draws a project's epics as buildings and their issues as floors. A project with no issues shows an option to build a sample city.

**I don't see the "Ask the City Planner" button.** It appears only when Rovo is turned on for your site. An organization admin can turn Rovo on in Atlassian Administration. Once it's on, reload the Skyline page and the button appears; the City Planner is also listed among your Rovo agents.

**Floors don't show pull requests or deployments.** Skyline's delivery status comes from the code tools connected to Jira:

1. Connect GitHub, Bitbucket or GitLab to Jira. For GitHub, a site admin installs the GitHub for Atlassian app and connects the repositories (see Atlassian's guide, [Connect GitHub Cloud to Jira](https://support.atlassian.com/jira-cloud-administration/docs/integrate-with-github/)).
2. Put the Jira issue key (like `PAY-42`) in branch names, commit messages or pull request titles, so they link to the issue.
3. For "live in production", deploy with an environment named like `production` (for example GitHub Actions jobs with `environment: production`).

Linked work usually shows within half an hour. For private repositories, each person may need to connect their own GitHub account in Atlassian before the Teamwork Graph shows them that code; until then, Skyline falls back to Jira's Development summary.

See also the [privacy policy](PRIVACY.md).
