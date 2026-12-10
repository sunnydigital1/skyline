# Skyline support

Need help, found a bug, or have an idea? Open an issue: https://github.com/sunnydigital1/skyline/issues

Please include:

- What you were doing and what you expected to happen
- What happened instead (a screenshot helps)
- Your Jira site type (Cloud) and whether Rovo is turned on

Please don't include personal data or anything confidential from your Jira site in a public issue.

## Common questions

**The city is empty.** Skyline draws a project's epics as buildings and their issues as floors. A project with no issues shows an option to build a sample city.

**I don't see the "Ask the City Planner" button.** It appears only when Rovo is turned on for your site.

**Floors don't show pull requests or deployments.** Delivery status needs GitHub, Bitbucket or GitLab connected to Jira, with issue keys in branch names, commits or pull request titles. For private repositories, each person may need to connect their own GitHub account in Atlassian before the Teamwork Graph shows them that code. Until then, Skyline falls back to Jira's Development summary.

See also the [privacy policy](PRIVACY.md).
