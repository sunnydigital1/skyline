# Skyline

**Your Jira project as a living 3D city.** Every epic is a building and every issue is a floor. Finished work lights up, work in progress has a crane on it, and anything blocked or slipping has a beacon pulsing on its roof. The city updates live as your team moves work, and the Timelapse button replays how the whole project was built.

Built with [Forge](https://developer.atlassian.com/platform/forge/) for Atlassian Codegeist 2026. It runs entirely on Atlassian (no outside servers or calls) and only ever sees the issues the viewer is already allowed to see.

## What you see

| In the city | In Jira |
| --- | --- |
| Building | An epic (issues without one go to the "Unplanned" lot) |
| Floor | An issue. Done floors sit at the bottom, planned ones on top |
| Green floor with warm windows | Done |
| Blue floor, crane on the building | In progress |
| Cyan floor with a glowing band | Waiting on review (a status like "In Review", "QA" or "Testing") |
| See-through floor | To do |
| Amber floor and beacon | At risk: overdue, in progress 5+ days, or an open high-priority bug |
| Red floor and beacon | Blocked by an unfinished issue |
| Gold crown and flag | Topped out: every issue in the epic is done |
| Corner light: blue / violet | Unfinished work with linked code: pull request open / merged, not live yet |
| Blinking windows | Done in Jira, but the code isn't in production yet (steady windows: live) |

## Features

- **Live city.** Checks Jira every few seconds while the page is open. Changed floors flash, new ones rise, and a finished epic gets fireworks. Changes from teammates show up too.
- **Timelapse.** Replays the project from its first issue using the status history, one change at a time, with the sky following the time each change really happened.
- **Real skies.** The sky follows the viewer's own clock (sunrise, day, golden hour, night with stars) with drifting clouds, so New York and California see different skies at the same moment.
- **Delivery status (Teamwork Graph).** Skyline reads the pull requests and deployments linked to each issue from Atlassian's Teamwork Graph (GitHub, Bitbucket or GitLab connected to Jira). Done floors whose code is not in production yet blink their windows, unfinished floors with code get a small corner light, the header counts what's live and what's "done, not live", and a toast announces when an issue reaches production. It catches the two gaps a board can't show: work marked Done that hasn't shipped, and code in production whose issue was never closed.
- **Building summaries.** Click a building to fly to it and get a plain-language rundown: what's blocked, what's overdue, what's waiting on review and what's next.
- **City Planner (Rovo agent).** Ask "which building is in the most trouble?", "what's blocking us?", "what changed this week?", "what's done but not live yet?" or "write a standup update". Every answer comes from the same city model, and the agent is only allowed to state facts its actions return (no estimates or forecasts), so it can't invent numbers. It can also post a comment on an issue when you ask (Rovo asks you to confirm first). Open it from the **Ask the City Planner** buttons in Skyline or from Rovo Chat.
- **MCP tools.** The City Planner's read actions are also exposed through `rovo:mcp`, for custom agents in Rovo Studio and, once an admin enables it, outside AI apps such as Claude.
- **Sample city.** An empty project offers to build a sample city (8 epics, 42 issues) so you can try it straight away.

## How it works

- `manifest.yml` declares one Jira project page (`jira:projectPage`) with a Custom UI resource and a resolver function.
- `static/skyline` is the UI: plain JavaScript, [three.js](https://threejs.org/) for the 3D scene, built with Vite.
  - `src/jira.js` reads Jira through `requestJira` from `@forge/bridge` (enhanced JQL search, bulk changelogs, statuses) and the Teamwork Graph through `requestTeamworkGraph`.
  - `src/devinfo.js` builds the Teamwork Graph queries (curated `jiraWorkItemLinkedExternalPullRequests` and `jiraWorkItemLinkedExternalDeployments`) and turns the answers into a code status per issue. The UI and the City Planner share it.
  - `src/model.js` turns issues into buildings and floors, works out risks, and diffs two cities for live updates.
  - `src/scene.js` draws the city; `src/sky.js` and `src/skyfx.js` handle time of day, clouds, stars, sun and moon.
  - `src/timelapse.js` rebuilds the project at any point in its history.
  - `src/seed.js` creates the sample city; `src/mock.js` and `dev/bridge-stub.js` power the local preview.
- `src/index.js` exports the backend functions; `src/planner/` holds the City Planner's actions (`actions.js`), its Jira access (`jira.js`) and its Teamwork Graph access (`graph.js`), which reuse `static/skyline/src/model.js`.
- `agent/city-planner.md` is the agent's prompt. `manifest.yml` declares the agent (`rovo:agent`), its six actions (`action`) and the MCP server (`rovo:mcp`).

Scopes: `read:jira-work` to read the project; `write:jira-work`, used only to build the sample city or post a comment you asked the City Planner to write; `read:jira-user` to give sample issues owners; and three read-only Teamwork Graph scopes (`read:graph:issue:jira`, `read:graph:pull-request:external`, `read:graph:deployment:external`) for delivery status. The Teamwork Graph is in Preview, so an org admin has to approve these scopes when installing. If the graph can't be read, the city and the City Planner say delivery status is unknown instead of guessing. Everything runs as the signed-in person, so nobody sees issues they couldn't already see.

## Run it yourself

Requirements: Node 22.23.4+ or 24.22.1+ and the Forge CLI (`npm install -g @forge/cli`), logged in with `forge login`.

```sh
npm install
npm --prefix static/skyline install
npm run build:ui
forge deploy --environment development
forge install --site <your-site>.atlassian.net --product jira --environment development
```

Then open any Jira project and pick **Skyline** from the project's apps.

### Preview without Jira

```sh
npm --prefix static/skyline run build:mock
python3 -m http.server 5288 --directory static/skyline/mock-build
```

Open http://localhost:5288 to see a sample project. Handy URL options: `?hour=18.5` to preview a time of day, `?demo` to watch work get finished live, `?burst` for a project created all at once, `?empty` for the empty state.

To test the City Planner's actions against a stand-in Jira filled with the sample project:

```sh
npm run test:planner     # prints what the agent sees for each action
npm run test:grounding   # proves the agent's data contains nothing invented
```

The grounding check recounts everything straight from the raw Jira issues and confirms that every number, issue key, person and status the agent receives traces back to Jira, and that every count adds up. The agent's prompt (`agent/city-planner.md`) then requires it to state only what those results contain: no counting, estimating or forecasting of its own.

Rovo needs a site with Rovo switched on; a Forge demo site (`forge site provision`, then `forge install --demo-site`) has it.

## Privacy and support

Skyline stores nothing and sends nothing outside Atlassian. See the [privacy policy](PRIVACY.md) and [terms of use](TERMS.md).

Questions, bugs and ideas: [open an issue](https://github.com/sunnydigital1/skyline/issues). The [support page](SUPPORT.md) answers the common ones, including why delivery lights need GitHub, Bitbucket or GitLab connected to Jira (and, for private repositories, each person's GitHub account linked).
