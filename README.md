# @owvy/ship

Release kit for apps: every pull request carries a changelog fragment and, when people can see the change, a screenshot and a short release note. After a merge, `changelog build` writes the fragments into `changelog/HISTORY.md`, deploys are recorded as git tags, and each deploy posts what it shipped to Slack: one message with each new thing's headline, then one reply per thing with its pictures.

It is the release process of Karamelo, made configurable.

```sh
npm install --save-dev @owvy/ship
npx owvy-ship init
```

`init` adds `ship.config.ts` and `changelog/` (with `HISTORY.md` and `pending/`). It never overwrites a file.

## Agent skills

The package ships [Agent Skills](https://agentskills.io) that teach coding agents the process, at `skills/<name>/SKILL.md`. The [skills CLI](https://github.com/vercel-labs/skills) links them into `.agents/skills/` and each agent's own folder (such as `.claude/skills/`), so they update with the package:

```bash
npm install -D skills
npx skills sync -y
```

Add `"prepare": "skills sync -y"` to the scripts in `package.json` to relink them after every install. The skills CLI sends anonymous usage data unless `DISABLE_TELEMETRY=1` is set.

| Skill                 | What it does                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| `release-notes`       | Every pull request gets a changelog fragment; UI changes get screenshots and a `release.md`.                 |
| `release-screenshots` | Run the app on demo data, take the shots with `owvy-ship screenshot`, look at them, keep them small.         |
| `ship-deploy`         | Preview what ships, deploy an environment with `owvy-ship deploy`, post it to Slack, and fix or redo a post. |

Needs Node 22.18 or later, which loads `ship.config.ts` without a build step.

## Configuration

```ts
// ship.config.ts
import { defineConfig } from '@owvy/ship';

export default defineConfig({
  environments: {
    demo: {
      url: 'https://acme.dev',
      deploy: 'vercel deploy',
    },
    production: {
      url: 'https://acme.app',
      dependsOn: ['demo'],
      beforeDeploy: ['npm run ci', 'npm run test:mutation'],
      deploy: [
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
  screenshots: {
    baseUrl: 'http://localhost:3000',
    waitUntilHidden: '.skeleton',
  },
  warnWhenChanged: ['prisma/migrations/**', 'vercel.json'],
});
```

The GitHub repository is read from the `origin` remote (or `GITHUB_REPOSITORY` in Actions). A key the package doesn't know is an error that names the closest option, so a typo such as `beforDeploy` can't quietly skip your tests.

**Environments** are where the app deploys, keyed by the name you type: `npx owvy-ship deploy production`.

| Option            | What it does                                                                                                                                    | Default                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `url`             | Where it runs. Messages name it by its host (`acme.app`), and the Slack post links it.                                                          | none (named by its key) |
| `dependsOn`       | Environments deployed first with the same commit, such as a demo before production.                                                             | none                    |
| `beforeDeploy`    | Commands that must pass before anything changes, such as the full test suite. They run after the question.                                      | none                    |
| `deploy`          | The commands that deploy it, in order.                                                                                                          | none (can't `deploy`)   |
| `disabled`        | Stops deploys for now: `true`, or better the reason, such as `'Neon migration until Friday'`. Environments that `dependsOn` it are stopped too. | `false`                 |
| `afterDeploy`     | Commands that check the live environment, such as read-only smoke tests. A failure can't undo the deploy.                                       | none                    |
| `rollbackHint`    | The command shown (never run) when `afterDeploy` fails.                                                                                         | none                    |
| `confirmByTyping` | Ask the person to type the environment's key instead of answering yes.                                                                          | `false`                 |
| `anyBranch`       | Deploy from whatever branch is checked out, such as a preview of a pull request. Otherwise `deploy` needs the default branch, matching origin.  | `false`                 |
| `keys`            | The keys of the place it reads, such as the 1Password item `Live`: `keys: keys.Live` (see Keys).                                                | none                    |
| `syncKeysTo`      | Where `env sync` copies them, which `deploy` does by itself before the `deploy` commands, such as `vercel({ ... })`.                            | none                    |
| `notify`          | Post each deploy to the channels in `notify`.                                                                                                   | `false`                 |

Each command is a string, or `{ run, env }` to give that command its own environment variables. An `env` value starting with `op://`, `env:` or `cmd:` is a secret, read before anything changes and never printed. In `deploy` and `afterDeploy`, a value can also be one of the environment's keys, which deploy has already read: `{ run: 'npx drizzle-kit migrate', env: { DATABASE_URL: keys.DATABASE_URL_UNPOOLED } }`. No other command gets the keys' values.

**Everything else:**

| Option                                                           | What it does                                                                                                                                                                                                                               | Default                           |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| `notify.slack.channel`, `notify.slack.token`                     | Where releases are posted, and the bot token (a secret reference).                                                                                                                                                                         | `#release`, `env:SLACK_BOT_TOKEN` |
| `warnWhenChanged`                                                | Paths (git pathspecs) that deserve a second look before a deploy, such as `['prisma/migrations/**', 'vercel.json']`. `pending` and `deploy` list the files under them that changed since the last deploy. A warning only; it never blocks. | none                              |
| `screenshots.baseUrl`                                            | Where the app runs locally; page paths are opened from here.                                                                                                                                                                               | `http://localhost:3000`           |
| `screenshots.waitUntilHidden`                                    | A CSS selector for loading placeholders to wait out.                                                                                                                                                                                       | none                              |
| `screenshots.browserPath`                                        | A Chromium to use instead of Playwright's own.                                                                                                                                                                                             | none                              |
| `changelog.directory`, `changelog.maxBullets`                    | The changelog folder, and bullets per fragment.                                                                                                                                                                                            | `changelog`, `5`                  |
| `media.maxFiles`, `media.maxImageBytes`, `media.maxClipBytes`    | Release media limits per pull request.                                                                                                                                                                                                     | `3`, 1 MB, 5 MB                   |
| `releaseNote.maxBullets`, `maxBulletLength`, `maxHeadlineLength` | Limits for `release.md`.                                                                                                                                                                                                                   | `3`, `100`, `60`                  |
| `defaultBranch`                                                  | The branch deploys ship from (GitHub's default branch).                                                                                                                                                                                    | `main`                            |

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

Use the reusable workflow in [owvy/.github](https://github.com/owvy/.github): it checks fragments on pull requests and writes them into `HISTORY.md` after merge.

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
npx owvy-ship deploy <env>             # check, deploy, record, verify and post
npx owvy-ship deploy <env> --dry-run   # print what it would do, and do none of it
npx owvy-ship deploy <env> --skip-before-deploy   # an emergency fix: no beforeDeploy (the question says so)
```

`deploy` refuses unless the checkout is a clean default branch that matches origin, then shows what ships (with any `warnWhenChanged` files that changed) and:

1. makes the automatic checks: when a command calls `vercel`, that `.vercelignore` keeps out every root entry of `.gitignore` (`vercel deploy` uploads the folder from disk) and that `vercel whoami` passes; when one calls `op`, that 1Password is unlocked; and for each environment with `keys`, that every required key has a value (`env check`) and, with `syncKeysTo`, what the sync will change. Then it reads every secret the commands need. A check of your own goes first in `beforeDeploy`. Any failure stops it in seconds, not after the tests;
2. asks (`--yes` answers it; with `confirmByTyping` the key must be typed, or passed as `--confirm <env>`);
3. runs `beforeDeploy` of the environment and of its `dependsOn`, and stops if one fails or the checkout changed while they ran;
4. deploys each `dependsOn` environment, then this one: its keys to `syncKeysTo` (as read in step 1), each `deploy` command in order, then a `deploy/<env>/<time>` tag;
5. runs `afterDeploy`; a failure can't undo the deploy, so it says so loudly with `rollbackHint`;
6. posts the release to Slack when `notify` is on, or one line saying what failed.

Everything that needs you (sign-ins, 1Password, the question) happens in the first seconds, so you can walk away during the long checks. Nothing changes before step 4. Anything specific to one app (wiping a demo database, pushing a deploy branch) stays a command of its own in `deploy`. Slack problems only warn: they never fail a deploy.

`--dry-run` prints what ships and each of these steps with its commands, the secrets they read and where from, and what would stop the deploy at once (an unclean checkout, a missing `.vercelignore` entry). It runs no command, reads no secret and deploys nothing, so it works without a sign-in.

Ctrl-C during a command stops that command; ship waits for it to end and says where the deploy stopped (`vercel deploy --prod` was stopped with Ctrl-C), and a deploy that had started also says it may be half done. A CI job that is cancelled gets the same report.

The steps are also commands of their own, for a deploy script that does more:

```sh
npx owvy-ship pending [env] [--preview] [--json]  # what merged since the last deploy; --preview adds the post the next one sends
npx owvy-ship record <env>                        # after a deploy: tag HEAD as deploy/<env>/<UTC time> and push the tag
npx owvy-ship notify <env> --yes                  # post what that deploy shipped to Slack
npx owvy-ship notify <env> --failed "Migrations failed" [--failed-at demo]
```

`notify` reads the pictures and release notes from the current checkout, so run it from the commit you deployed. Without `--yes` it shows the post and asks first. Slack failures exit with 1; a deploy script that must not fail on them can ignore that.

## Keys

List the keys the app uses once, where they are kept, and let each environment pick the place it reads (a 1Password item) and, if it has a host, where `env sync` copies them (`syncKeysTo`):

```ts
// ship.config.ts
import { defineConfig } from '@owvy/ship';
import { onePasswordKeys, vercel } from '@owvy/ship/plugins';

const keys = onePasswordKeys({
  vault: 'Acme',
  items: ['Preview', 'Live'],
  keys: {
    APP_SECRET_KEY: { note: 'Never change it: stored tokens are encrypted with it.' },
    DATABASE_URL: { note: 'Neon, pooled' },
    DATABASE_URL_UNPOOLED: { copy: false }, // only the migration command reads it
    STRIPE_SECRET_KEY: { required: ['Live'] }, // missing in Preview is fine
    NEXT_PUBLIC_POSTHOG_TOKEN: { required: false },
  },
  // One value for every environment, from one item.
  shared: { item: 'Global', keys: { RESEND_API_KEY: {} } },
});

const migrate = { run: 'npx drizzle-kit migrate', env: { DATABASE_URL: keys.DATABASE_URL_UNPOOLED } };

export default defineConfig({
  environments: {
    preview: {
      keys: keys.Preview,
      syncKeysTo: vercel({ environment: 'preview' }),
      deploy: [migrate, 'vercel deploy'],
    },
    production: {
      keys: keys.Live,
      syncKeysTo: vercel({ environment: 'production' }),
      deploy: [migrate, 'vercel deploy --prod'],
    },
  },
});
```

`DATABASE_URL` is the `DATABASE_URL` field of `Preview` for preview and of `Live` for production; `RESEND_API_KEY` comes from `Global` for both. In a step, `keys.DATABASE_URL_UNPOOLED` is read from the item the step's environment picks. Only the listed keys are read, checked and copied; anything else in an item is left alone. Item and key names are typed, so `keys.Prevew` or `keys.DATABASE_URL_UNPOOLD` is an error in the editor. A key listed both in `keys` and `shared.keys`, or an item named like a key, is a config error.

| Key option | What it does                                                                                                                                 | Default |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| `required` | `true`: every item needs a value. `false`: none does. A list of items, such as `['Live']`: only those do.                                    | `true`  |
| `copy`     | `false` keeps it out of `syncKeysTo`, for a key only deploy commands read, such as a migration URL. `env check` and `env pull` still see it. | `true`  |
| `note`     | Why it exists or how to handle it; Vercel keeps it as the variable's comment.                                                                | none    |

```sh
npx owvy-ship env check production   # fails when a required key has no value (deploy runs it by itself)
npx owvy-ship env sync production    # shows what it would create or update, asks, writes (deploy does it by itself)
npx owvy-ship env pull preview       # writes .env.local (it must be git-ignored); --file, --force
```

The keys list is the truth: `sync` only creates and updates, never deletes. It lists what the host holds that isn't a key, and leaves alone what it can't change safely (on Vercel: a variable shared by several environments, or tied to a Git branch). Values are never printed.

### Built-in plugins

| Plugin                                                       | What it does                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onePasswordKeys({ vault, items, keys, shared?, account? })` | Reads the item an environment picks (`keys.Live`) with the `op` CLI (signed in, or `OP_SERVICE_ACCOUNT_TOKEN`; `account: 'my'` when op knows several accounts), and `shared.item` for `shared.keys`: a key is the field with its name. Never writes to 1Password.                                                                                                                                                                         |
| `envFileKeys({ files, keys, shared? })`                      | Reads named sets of `.env` files, such as `files: { local: ['.env', '.env.local'] }` (an environment picks `keys.local`), and `shared: { files: ['.env'], keys }`; a later file wins.                                                                                                                                                                                                                                                     |
| `vercel({ environment, readable?, ignore?, token? })`        | Writes to one Vercel environment of the project `vercel link` saved (or `VERCEL_PROJECT_ID`), as you are signed in with `vercel login` (or `VERCEL_TOKEN`, or `token: 'op://…'`). Keys are stored as sensitive (nobody can read them back; 1Password still has them), except `NEXT_PUBLIC_*`, which the browser gets anyway; `readable` changes that list. In Vercel's development environment every key is readable, as Vercel requires. |

Another vault or host needs nothing from this package. `groupedKeys` builds the same shape from where each place is and how to read one, and a host is a plain `EnvTarget` object:

```ts
import { groupedKeys, type KeyOptions } from '@owvy/ship';

const dopplerKeys = <const Config extends string, Key extends string>(options: {
  configs: readonly Config[];
  keys: Record<Key, KeyOptions<NoInfer<Config>>>;
}) =>
  groupedKeys({
    name: 'Doppler',
    keys: options.keys,
    places: Object.fromEntries(options.configs.map((config) => [config, config])),
    describe: (config: string) => `Doppler config ${config}`,
    read: async (context, config: string) => {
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
    shared: null,
  });
```

`makeKeys` takes a bare `KeySource` (`name`, `keys`, `places`, `describe`, `problem`, `read`) for anything that doesn't fit that shape.

Everything is also exported for scripts: `releasePost`, `postRelease`, `readSinceLastDeploy`, `buildHistory` and the rest (see `dist/index.d.ts`).

## License

MIT
