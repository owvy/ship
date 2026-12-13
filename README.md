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

| Skill                 | What it does                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| `release-notes`       | Every pull request gets a changelog fragment; UI changes get screenshots and a `release.md`.                 |
| `release-screenshots` | Run the app on demo data, take the shots with `owvy-ship screenshot`, look at them, keep them small.         |
| `ship-deploy`         | Preview what ships, deploy an environment with `owvy-ship deploy`, post it to Slack, and fix or redo a post. |

Needs Node 22.18 or later, which loads `owvy.config.ts` without a build step.

## Configuration

```ts
// owvy.config.ts
import { defineConfig } from '@owvy/ship';

export default defineConfig({
  ship: {
    environments: {
      demo: {
        name: 'acme.dev',
        deploy: 'vercel deploy',
      },
      production: {
        name: 'acme.app',
        dependsOn: ['demo'],
        beforeDeploy: ['npm run ci', 'npm run test:mutation'],
        deploy: [
          'npm run env:sync -- production',
          { run: 'npx prisma migrate deploy', env: { DATABASE_URL: 'op://Acme/Live/DATABASE_URL_UNPOOLED' } },
          'vercel deploy --prod',
        ],
        afterDeploy: ['npm run test:smoke'],
        rollbackHint: 'vercel rollback',
        confirmByTyping: true,
        notify: true,
      },
    },
    notify: {
      slack: { channel: '#release', token: 'op://Acme/Slack release bot/SLACK_BOT_TOKEN' },
    },
    watch: { migrations: 'prisma/migrations/*/migration.sql' },
    screenshots: {
      baseUrl: 'http://localhost:3000',
      waitUntilHidden: '.skeleton',
    },
  },
});
```

The GitHub repository is read from the `origin` remote (or `GITHUB_REPOSITORY` in Actions). A key the package doesn't know is an error that names the closest option, so a typo such as `beforDeploy` can't quietly skip your tests.

**Environments** are where the app deploys, keyed by the name you type: `npx owvy-ship deploy production`.

| Option            | What it does                                                                                                                                    | Default               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `name`            | How people know it, in messages and the Slack post.                                                                                             | the key               |
| `dependsOn`       | Environments deployed first with the same commit, such as a demo before production.                                                             | none                  |
| `preflight`       | Your own quick checks that must pass first. Vercel and 1Password sign-ins are already checked for you (see below).                              | none                  |
| `beforeDeploy`    | Commands that must pass before anything changes, such as the full test suite. They run after the question.                                      | none                  |
| `deploy`          | The commands that deploy it, in order.                                                                                                          | none (can't `deploy`) |
| `disabled`        | Stops deploys for now: `true`, or better the reason, such as `'Neon migration until Friday'`. Environments that `dependsOn` it are stopped too. | `false`               |
| `afterDeploy`     | Commands that check the live environment, such as read-only smoke tests. A failure can't undo the deploy.                                       | none                  |
| `rollbackHint`    | The command shown (never run) when `afterDeploy` fails.                                                                                         | none                  |
| `confirmByTyping` | Ask the person to type the environment's key instead of answering yes.                                                                          | `false`               |
| `env`             | Where its variables are kept: a source plugin, such as `onePassword({ ... })` (see Environment variables).                                      | none                  |
| `syncEnv`         | Where `env sync` copies them: a target plugin, such as `vercel({ ... })`.                                                                       | none                  |
| `notify`          | Post each deploy to the channels in `ship.notify`.                                                                                              | `false`               |

Each command is a string, or `{ run, env }` to give that command its own environment variables. An `env` value starting with `op://`, `env:` or `cmd:` is a secret, read before anything changes and never printed.

**Everything else:**

| Option                                                           | What it does                                                         | Default                                |
| ---------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------- |
| `notify.slack.channel`, `notify.slack.token`                     | Where releases are posted, and the bot token (a secret reference).   | `#release`, `env:SLACK_BOT_TOKEN`      |
| `envVariables`                                                   | Variables that need more than a value (see Environment variables).   | none                                   |
| `watch.<label>`                                                  | A git pathspec; `pending` lists new matching files under that label. | none                                   |
| `screenshots.baseUrl`                                            | Where the app runs locally; page paths are opened from here.         | `http://localhost:3000`                |
| `screenshots.waitUntilHidden`                                    | A CSS selector for loading placeholders to wait out.                 | none                                   |
| `screenshots.browserPath`                                        | A Chromium to use instead of Playwright's own.                       | none                                   |
| `skills.folders`                                                 | Where the agent skills are installed.                                | `['.claude/skills', '.agents/skills']` |
| `changelog.directory`, `changelog.maxBullets`                    | The changelog folder, and bullets per fragment.                      | `changelog`, `5`                       |
| `media.maxFiles`, `media.maxImageBytes`, `media.maxClipBytes`    | Release media limits per pull request.                               | `3`, 1 MB, 5 MB                        |
| `releaseNote.maxBullets`, `maxBulletLength`, `maxHeadlineLength` | Limits for `release.md`.                                             | `3`, `100`, `60`                       |
| `mainBranch`                                                     | The branch deploys ship from.                                        | `main`                                 |

The Slack token belongs to a Slack app with `chat:write` and `files:write`, invited to the channel. Secrets are references, never values: `env:NAME` reads an environment variable, `op://…` reads 1Password with its CLI (`op`), and `cmd:<command>` uses what a command prints (for any other vault, e.g. `cmd:pass show slack/release`). They are never printed or written.

## Pull requests

- `changelog/pending/<number>.md`: one to five `- ` bullets, plain text.
- `changelog/media/<number>/`: up to three screenshots (`.png`, `.jpg`, `.webp`, `.gif`, under 1 MB) or clips (`.mp4`, `.mov`, `.gif`, under 5 MB), and an optional `release.md`: a `# Headline` of at most 60 characters and at most three `- ` bullets of at most 100.

```sh
npx owvy-ship changelog check <number>   # what CI checks
npx owvy-ship screenshot <number> /settings --size tablet   # save a release screenshot of the local app
npx owvy-ship screenshot <number> http://admin.localhost:3000/users   # a full URL, for an app with several hosts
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
npx owvy-ship deploy <env>   # check, deploy, record, verify and post
```

`deploy` refuses unless the checkout is a clean main branch that matches origin, then shows what ships and:

1. makes the automatic checks: when a command calls `vercel`, that `.vercelignore` keeps out every root entry of `.gitignore` (`vercel deploy` uploads the folder from disk) and that `vercel whoami` passes; when one calls `op`, that 1Password is unlocked; and for each environment with an `env` source, that every required variable is there (`env check`). Then it runs `preflight` and reads every secret the commands need. Any failure stops it in seconds, not after the tests;
2. asks (`--yes` answers it; with `confirmByTyping` the key must be typed, or passed as `--confirm <env>`);
3. runs `beforeDeploy` of the environment and of its `dependsOn`, and stops if one fails or the checkout changed while they ran;
4. deploys each `dependsOn` environment, then this one: each `deploy` command in order, then a `deploy/<env>/<time>` tag;
5. runs `afterDeploy`; a failure can't undo the deploy, so it says so loudly with `rollbackHint`;
6. posts the release to Slack when `notify` is on, or one line saying what failed.

Everything that needs you (sign-ins, 1Password, the question) happens in the first seconds, so you can walk away during the long checks. Nothing changes before step 4. Anything specific to one app (wiping a demo database, pushing a deploy branch) stays a command of its own in `deploy`. Slack problems only warn: they never fail a deploy.

The steps are also commands of their own, for a deploy script that does more:

```sh
npx owvy-ship pending [env] [--post] [--json]   # what merged since the last deploy, and the post the next one sends
npx owvy-ship record <env>                      # after a deploy: tag HEAD as deploy/<env>/<UTC time> and push the tag
npx owvy-ship announce <env> --yes              # post what that deploy shipped to Slack
npx owvy-ship announce-failure <env> --reason "Migrations failed" [--failed-at demo]
```

`announce` reads the pictures and release notes from the current checkout, so run it from the commit you deployed. Without `--yes` it shows the post and asks first. Slack failures exit with 1; a deploy script that must not fail on them can ignore that.

## Environment variables

Each environment says where its variables are kept (`env`) and, if it has a host, where `env sync` copies them (`syncEnv`):

```ts
// owvy.config.ts
import { defineConfig } from '@owvy/ship';
import { envFiles, onePassword, vercel } from '@owvy/ship/plugins';

export default defineConfig({
  ship: {
    environments: {
      local: {
        env: envFiles('.env.example', '.env.secrets'),
      },
      preview: {
        env: onePassword({ vault: 'Acme', item: 'Preview', sharedItem: 'Global' }),
        syncEnv: vercel({ environment: 'preview' }),
      },
      production: {
        env: onePassword({ vault: 'Acme', item: 'Live', sharedItem: 'Global' }),
        syncEnv: vercel({ environment: 'production' }),
        deploy: 'vercel deploy --prod',
      },
    },
  },
});
```

Every variable the source holds is synced, as a secret. Add `envVariables` only for the ones that need more than a value:

```ts
envVariables: {
  APP_SECRET_KEY: { required: true, note: 'Never change it: stored tokens are encrypted with it.' },
  NEXT_PUBLIC_POSTHOG_TOKEN: { secret: false },
  RESEND_API_KEY: { required: ['production'] }, // missing on preview is fine
},
```

| Variable option | What it does                                                                                                                                                 | Default |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| `required`      | `true`: every environment needs it. A list, such as `['production']`: only those do; elsewhere it's optional. The list may only name keys of `environments`. | `false` |
| `secret`        | `false` for values that may be shown, such as public keys.                                                                                                   | `true`  |
| `note`          | Why it exists or how to handle it; Vercel keeps it as the variable's comment.                                                                                | none    |

```sh
npx owvy-ship env check production   # fails when a required value is missing (deploy runs it by itself)
npx owvy-ship env sync production    # shows what it would create or update, asks, writes
npx owvy-ship env pull preview       # writes .env.local (it must be git-ignored); --file, --force
```

The source is the truth: `sync` only creates and updates, never deletes. It lists what the host holds that the source doesn't, and leaves alone what it can't change safely (on Vercel: a variable shared by several environments, or tied to a Git branch). Values are never printed.

### Built-in plugins

| Plugin                                      | What it does                                                                                                                                                               |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onePassword({ vault, item, sharedItem? })` | Reads `item` with the `op` CLI (signed in, or `OP_SERVICE_ACCOUNT_TOKEN`). Fields named like a variable (`API_KEY`) are the values; `sharedItem`'s fields come underneath. |
| `envFiles(...files)`                        | Reads `.env` files; a later file wins.                                                                                                                                     |
| `vercel({ environment, ignore?, token? })`  | Writes to one Vercel environment of the project `vercel link` saved (or `VERCEL_PROJECT_ID`), with `env:VERCEL_TOKEN` (or `token: 'op://…'`).                              |

Share settings with a constant: `const vault = { vault: 'Acme', sharedItem: 'Global' }`, then `onePassword({ ...vault, item: 'Live' })`.

A plugin is a plain object, so another vault or host needs nothing from this package. The `EnvSource` and `EnvTarget` types describe them:

```ts
const doppler = (config: string): EnvSource => ({
  name: 'Doppler',
  describe: () => `Doppler config ${config}`,
  read: async (context) => {
    const json = await context.exec('doppler', [
      'secrets',
      'download',
      '--no-file',
      '--format',
      'json',
      '--config',
      config,
    ]);
    return new Map(Object.entries(JSON.parse(json) as Record<string, string>));
  },
});
```

Everything is also exported for scripts: `releasePost`, `postRelease`, `readSinceLastDeploy`, `foldFragments` and the rest (see `dist/index.d.ts`).

## License

MIT
