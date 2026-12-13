# @owvy/ship

Release kit for apps: every pull request carries a changelog fragment and, when people can see the change, a screenshot and a short release note. Merges fold the fragments into `changelog/HISTORY.md`, deploys are recorded as git tags, and each deploy posts what it shipped to Slack: one message with each new thing's headline, then one reply per thing with its pictures.

It is the release process of Karamelo, made configurable.

```sh
npm install --save-dev @owvy/ship
npx owvy-ship init
```

`init` adds `owvy.config.ts`, `changelog/` (with `HISTORY.md` and `pending/`) and the agent skills below. It never overwrites a file.

## Agent skills

The package ships skills that teach Claude (and other agents) the process. They go in `.claude/skills/`, and in `.agents/skills/` too when the repo has that folder. `npx owvy-ship skills` brings them up to date after upgrading the package.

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
      demo: { name: 'acme.dev', deploy: 'npm run deploy -- demo' },
      app: { name: 'acme.app', deploy: 'npm run deploy -- app', announce: true }, // announce: posts to Slack
    },
    slack: {
      channel: '#release',
      token: 'op://Acme/Slack release bot/SLACK_BOT_TOKEN', // or 'env:SLACK_BOT_TOKEN' (default)
    },
    migrations: 'prisma/migrations/*/migration.sql', // listed by `pending`; default none
    screenshots: {
      baseUrl: 'http://localhost:3000', // the app running locally (default)
      hosts: { staff: 'http://app.localhost:3000' }, // optional, for --host
      loadingSelector: '.mantine-Skeleton-root', // wait until these are gone
    },
  },
});
```

| Option                                                            | Default                                               |
| ----------------------------------------------------------------- | ----------------------------------------------------- |
| `changelog.directory`                                             | `changelog`                                           |
| `changelog.maxBullets`                                            | `5`                                                   |
| `mainBranch`                                                      | `main`                                                |
| `media.maxFiles`, `media.maxImageBytes`, `media.maxClipBytes`     | `3`, 1 MB, 5 MB                                       |
| `releaseNote.maxBullets`, `maxBulletLength`, `maxHeadlineLength`  | `3`, `100`, `60`                                      |
| `slack.channel`, `slack.token`                                    | `#release`, `env:SLACK_BOT_TOKEN`                     |
| `screenshots.baseUrl`, `hosts`, `loadingSelector`, `chromiumPath` | `http://localhost:3000`, none, none, Playwright's own |
| `sites.<key>.deploy`                                              | none (no `owvy-ship deploy` for that site)            |
| `sites.<key>.announce`                                            | `false`                                               |

The Slack token belongs to a Slack app with `chat:write` and `files:write`, invited to the channel. `op://` references are read with the 1Password CLI (`op`) on your machine and never printed or written.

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

`deploy` refuses unless the checkout is a clean main branch that matches origin, shows what ships, and asks (`--yes` skips the question). When the site's `deploy` command succeeds it tags the commit and posts to Slack; when it fails it posts one line saying so. Slack problems only warn: they never fail a deploy.

The steps are also commands of their own, for a deploy script that does more:

```sh
npx owvy-ship pending [site] [--post]   # what merged since the last deploy, and the post the next one sends
npx owvy-ship record <site>             # after a deploy: tag HEAD as deploy/<site>/<UTC time> and push the tag
npx owvy-ship announce <site> --yes     # post what that deploy shipped to Slack
npx owvy-ship announce-failure <site> --reason "Migrations failed" [--failed-at demo]
```

`announce` reads the pictures and release notes from the current checkout, so run it from the commit you deployed. Without `--yes` it shows the post and asks first. Slack failures exit with 1; a deploy script that must not fail on them can ignore that.

Everything is also exported for scripts: `releasePost`, `postRelease`, `readSinceLastDeploy`, `foldFragments` and the rest (see `dist/index.d.ts`).

## License

MIT
