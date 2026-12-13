# @owvy/ship

Release kit for apps: every pull request carries a changelog fragment and, when people can see the change, a screenshot and a short release note. Merges fold the fragments into `changelog/HISTORY.md`, deploys are recorded as git tags, and each deploy posts what it shipped to Slack: one message with each new thing's headline, then one reply per thing with its pictures.

It is the release process of Karamelo, made configurable.

```sh
npm install --save-dev @owvy/ship
npx owvy-ship init
```

`init` adds `owvy.config.ts`, `changelog/` (with `HISTORY.md` and `pending/`) and the agent skills below. It never overwrites a file.

## Agent skills

The package ships [Agent Skills](https://agentskills.io) that teach coding agents the process. They go in `.claude/skills/` (Claude Code) and `.agents/skills/` (Codex, Cursor, Copilot, Gemini and other agents that read that folder); `ship.skills.folders` changes the list.

Each installed `SKILL.md` ends with a stamp naming the package version and a hash of its text. After upgrading the package:

- every command warns when installed skills are older than the package;
- `npx owvy-ship skills` updates the stale ones and adds missing ones;
- a skill you edited by hand is kept and reported, and `--force` replaces it;
- `npx owvy-ship skills --check` fails when a skill is missing or stale, for CI.

| Skill                 | What it does                                                                                         |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| `release-notes`       | Every pull request gets a changelog fragment; UI changes get screenshots and a `release.md`.         |
| `release-screenshots` | Run the app on demo data, take the shots with `owvy-ship screenshot`, look at them, keep them small. |
| `ship-deploy`         | Preview what ships, deploy a site with `owvy-ship deploy`, post it to Slack, and fix or redo a post. |

Needs Node 22.18 or later, which loads `owvy.config.ts` without a build step.

## Configuration

```ts
// owvy.config.ts
import { defineConfig } from '@owvy/ship';

export default defineConfig({
  ship: {
    repository: 'acme/app', // default: read from the origin remote
    sites: {
      demo: { name: 'acme.dev', deploy: 'vercel deploy' },
      app: {
        name: 'acme.app',
        first: 'demo', // ship the demo with the same commit first
        checks: ['npm run ci', 'npm run test:mutation'], // must pass before anything changes
        deploy: [
          'npm run env:sync -- production',
          { run: 'npx prisma migrate deploy', env: { DATABASE_URL: 'op://Acme/Live/DATABASE_URL_UNPOOLED' } },
          'vercel deploy --prod',
        ],
        verify: ['npm run test:smoke'], // checks the live site
        rollback: 'vercel rollback', // shown when verify fails
        confirm: 'type', // type "app" to go on
        announce: true, // posts to Slack
      },
    },
    notify: {
      slack: {
        channel: '#release',
        token: 'op://Acme/Slack release bot/SLACK_BOT_TOKEN', // or 'env:SLACK_BOT_TOKEN' (default) or 'cmd:<command>'
      },
    },
    watch: { migrations: 'prisma/migrations/*/migration.sql' }, // files `pending` lists by label; default none
    screenshots: {
      baseUrl: 'http://localhost:3000', // the app running locally (default)
      hosts: { staff: 'http://app.localhost:3000' }, // optional, for --host
      loadingSelector: '.skeleton', // optional: wait until these are gone
    },
  },
});
```

| Option                                                            | Default                                                                      |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `changelog.directory`                                             | `changelog`                                                                  |
| `changelog.maxBullets`                                            | `5`                                                                          |
| `mainBranch`                                                      | `main`                                                                       |
| `media.maxFiles`, `media.maxImageBytes`, `media.maxClipBytes`     | `3`, 1 MB, 5 MB                                                              |
| `releaseNote.maxBullets`, `maxBulletLength`, `maxHeadlineLength`  | `3`, `100`, `60`                                                             |
| `notify.slack.channel`, `notify.slack.token`                      | `#release`, `env:SLACK_BOT_TOKEN` (no Slack when `notify.slack` is left out) |
| `screenshots.baseUrl`, `hosts`, `loadingSelector`, `chromiumPath` | `http://localhost:3000`, none, none, Playwright's own                        |
| `sites.<key>.deploy`, `checks`, `verify`                          | none; each a command, `{ run, env }`, or a list of them                      |
| `sites.<key>.first`, `rollback`                                   | none                                                                         |
| `sites.<key>.confirm`                                             | `'yes'` (or `'type'`)                                                        |
| `sites.<key>.announce`                                            | `false`                                                                      |
| `skills.folders`                                                  | `['.claude/skills', '.agents/skills']`                                       |
| `watch.<label>`                                                   | none (a git pathspec; `pending` lists matching new files under that label)   |

The Slack token belongs to a Slack app with `chat:write` and `files:write`, invited to the channel. Secrets are references, never values: `env:NAME` reads an environment variable, `op://…` reads 1Password with its CLI (`op`), and `cmd:<command>` uses what a command prints (for any other vault, e.g. `cmd:pass show slack/release`). They are never printed or written.

## Pull requests

- `changelog/pending/<number>.md`: one to five `- ` bullets, plain text.
- `changelog/media/<number>/`: up to three screenshots (`.png`, `.jpg`, `.webp`, `.gif`, under 1 MB) or clips (`.mp4`, `.mov`, `.gif`, under 5 MB), and an optional `release.md`: a `# Headline` of at most 60 characters and at most three `- ` bullets of at most 100.

```sh
npx owvy-ship changelog check <number>   # what CI checks
npx owvy-ship screenshot <number> /settings --size tablet   # save a release screenshot of the local app
```

`screenshot` opens the page with the app's own Playwright (an optional peer dependency), waits until it has loaded, and saves it to `changelog/media/<number>/`. It retakes at normal pixel density when the sharp shot is over the size limit, and refuses a fourth picture. Sizes: `desktop` 1440×900, `tablet` 1180×1024, `phone` 390×844.

A pull request with media or a `release.md` is a feature in the release post; the rest count as "smaller fixes and updates". A pull request is found from its squash-merge subject, `Title (#123)`.

## CI

Use the reusable workflow in [owvy/.github](https://github.com/owvy/.github): it checks fragments on pull requests and folds them into `HISTORY.md` after merge.

```yaml
# .github/workflows/changelog.yml
name: Changelog
on:
  pull_request:
  push: { branches: [main], paths: [changelog/pending/**] }
  workflow_dispatch:
permissions: { contents: write, pull-requests: read }
jobs:
  changelog:
    uses: owvy/.github/.github/workflows/changelog.yml@main
```

## Deploys

```sh
npx owvy-ship deploy <site>   # run the site's deploy command, then record it and post it
```

`deploy` refuses unless the checkout is a clean main branch that matches origin, then shows what ships and:

1. runs the `checks` of the site and of its `first` site, and stops if one fails or the checkout changed while they ran;
2. reads every secret reference in the steps' `env`, and stops if one can't be read;
3. asks (`--yes` skips it; a site with `confirm: 'type'` needs its key typed, or `--confirm <site>`);
4. ships the `first` site, then the site: each `deploy` command in order, then a `deploy/<site>/<time>` tag;
5. runs `verify`; a failure can't undo the deploy, so it says so loudly and names `rollback`;
6. posts the release to Slack, or one line saying what failed.

Nothing changes before step 3. A step's `env` goes to that command only: secrets are never printed or written. Anything specific to one app (wiping a demo database, pushing a deploy branch) stays a command of its own in `deploy`. Slack problems only warn: they never fail a deploy.

The steps are also commands of their own, for a deploy script that does more:

```sh
npx owvy-ship pending [site] [--post] [--json]   # what merged since the last deploy, and the post the next one sends
npx owvy-ship record <site>             # after a deploy: tag HEAD as deploy/<site>/<UTC time> and push the tag
npx owvy-ship announce <site> --yes     # post what that deploy shipped to Slack
npx owvy-ship announce-failure <site> --reason "Migrations failed" [--failed-at demo]
```

`announce` reads the pictures and release notes from the current checkout, so run it from the commit you deployed. Without `--yes` it shows the post and asks first. Slack failures exit with 1; a deploy script that must not fail on them can ignore that.

Everything is also exported for scripts: `releasePost`, `postRelease`, `readSinceLastDeploy`, `foldFragments` and the rest (see `dist/index.d.ts`).

## License

MIT
