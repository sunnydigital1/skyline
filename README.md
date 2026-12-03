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

## Features

- **Live city.** Checks Jira every few seconds while the page is open. Changed floors flash, new ones rise, and a finished epic gets fireworks. Changes from teammates show up too.
- **Timelapse.** Replays the project from its first issue using the status history, one change at a time, with the sky following the time each change really happened.
- **Real skies.** The sky follows the viewer's own clock (sunrise, day, golden hour, night with stars) with drifting clouds, so New York and California see different skies at the same moment.
- **Building summaries.** Click a building to fly to it and get a plain-language rundown: what's blocked, what's overdue, what's waiting on review and what's next.
- **Sample city.** An empty project offers to build a sample city (8 epics, 42 issues) so you can try it straight away.

## How it works

- `manifest.yml` declares one Jira project page (`jira:projectPage`) with a Custom UI resource and a resolver function.
- `static/skyline` is the UI: plain JavaScript, [three.js](https://threejs.org/) for the 3D scene, built with Vite.
  - `src/jira.js` reads Jira through `requestJira` from `@forge/bridge` (enhanced JQL search, bulk changelogs, statuses).
  - `src/model.js` turns issues into buildings and floors, works out risks, and diffs two cities for live updates.
  - `src/scene.js` draws the city; `src/sky.js` and `src/skyfx.js` handle time of day, clouds, stars, sun and moon.
  - `src/timelapse.js` rebuilds the project at any point in its history.
  - `src/seed.js` creates the sample city; `src/mock.js` and `dev/bridge-stub.js` power the local preview.
- `src/index.js` is the resolver, where the Rovo agent actions will live.

Scopes: `read:jira-work` to read the project and `write:jira-work`, used only when you ask it to build the sample city.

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
