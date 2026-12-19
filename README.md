# @owvy/ship

Ship an app the same careful way every time, from one config file.

- **Deploys you can walk away from.** `owvy-ship deploy production` checks everything that needs you first (sign-ins, keys, your yes), then runs the tests, deploys, tags the commit and checks the live site.
- **Keys kept in one place.** List your app's keys once. Each environment reads them from 1Password and copies them to Vercel before it deploys. Values are never printed.
- **Release notes that write themselves.** Each pull request carries a short changelog note and, when people can see the change, a screenshot. After a deploy, Slack gets one post with what shipped, and GitHub shows the deploy, through `reportTo` plugins.

It is the release process of [Karamelo](https://karamelo.app), made configurable for any app.

## Contents

- [Get started](#get-started)
- [Deploy](#deploy)
- [Keys](#keys)
- [Release notes on pull requests](#release-notes-on-pull-requests)
- [Report deploys](#report-deploys)
- [Post releases to Slack](#post-releases-to-slack)
- [Show deploys on GitHub](#show-deploys-on-github)
- [Agent skills](#agent-skills)
- [Recommended extras](#recommended-extras)
- [Reference](#reference)
- [Working on ship](#working-on-ship)

## Get started

You need Node 22.18 or later, which loads `ship.config.ts` without a build step.

```sh
npm install --save-dev @owvy/ship
npx owvy-ship init
```

`init` adds `ship.config.ts` and a `changelog/` folder. It never overwrites a file.

Then describe where your app deploys. Each environment is keyed by the name you type on the command line:

```ts
// ship.config.ts
import { defineConfig } from '@owvy/ship';

export default defineConfig({
  environments: {
    preview: {
      url: 'https://dev.acme.app',
      anyBranch: true, // a preview can come from any branch
      deploy: 'vercel deploy',
    },
    production: {
      url: 'https://acme.app',
      dependsOn: ['preview'], // deploy preview first, with the same commit
      beforeDeploy: 'npm test',
      deploy: 'vercel deploy --prod',
      afterDeploy: 'npm run test:smoke',
      rollbackHint: 'vercel rollback',
      confirmByTyping: true,
    },
  },
});
```

Try it without changing anything:

```sh
npx owvy-ship deploy production --dry-run
```

A misspelled option is an error that names the closest one, so a typo such as `beforDeploy` can't quietly skip your tests.

## Deploy

```sh
npx owvy-ship deploy <env>             # check, deploy, record, verify and post
npx owvy-ship deploy <env> --dry-run   # show what it would do, and do none of it
npx owvy-ship pending <env> --preview  # what merged since the last deploy, and the release post it would send
npx owvy-ship rollback <env>           # put the deploy before back (see Roll back)
```

Or run `npx owvy-ship` with no command (an app's `npm run ship`): in a terminal it shows a menu. Pick what to run with the arrow keys (deploy, a dry run, what's pending, keys, the release post), then the environment. It prints the command it runs, such as `$ owvy-ship deploy preview`, so you can type it next time. Without a terminal, such as in CI, it prints the help instead.

A deploy goes like this:

1. **It checks your checkout.** There must be no uncommitted changes, and you must be on an up-to-date default branch unless the environment has `anyBranch`. It shows what merged since the last deploy, and warns about files you asked it to watch (`warnWhenChanged`), such as migrations.
2. **It checks everything that needs you.** If a command calls `vercel`, it checks `vercel whoami`, and that `.vercelignore` covers your `.gitignore` (`vercel deploy` uploads the folder from disk). A folder covers everything in it. It checks that every required key has a value and shows what the key sync will change. It reads every secret the commands need.
3. **It asks.** Answer yes, or type the environment's name when it has `confirmByTyping`.
4. **It runs `beforeDeploy`,** such as your test suite, for this environment and the ones it depends on.
5. **It deploys.** First each `dependsOn` environment, then this one. For each: copy its keys to the host, run the `deploy` commands in order, and tag the commit `deploy/<env>/<time>`.
6. **It checks the live site** with `afterDeploy`. A failure there can't undo the deploy, so it says so loudly and shows your `rollbackHint`.
7. **It reports** to each reporter in the environment's `reportTo`, such as Slack and GitHub ([Report deploys](#report-deploys)): started, live or failed, and what shipped.

Steps 1 to 3 take seconds, so after you answer you can walk away while the tests run. Nothing changes before step 5. Reporters only warn; they never fail a deploy.

Ctrl-C stops the running command, and ship tells you where the deploy stopped. A deploy that had started also says it may be half done.

**First time on an existing app:** tag what is live now, so `pending` and the next deploy have a starting point:

```sh
npx owvy-ship record production <commit that is live>
```

**An emergency fix** can skip `beforeDeploy` with `--skip-before-deploy`. The question says so, so nobody skips the tests by accident.

**Something specific to one app,** such as wiping a demo database, is just another command in `deploy`, or code when a command isn't enough.

**A step can be code** when a command isn't enough: `{ name, run: async (step) => {}, env }`. `step.env` holds the step's `env` with each secret and key read, and `step.print`, `step.runCommand`, `step.waitFor` and `step.rootDirectory` do what they say. The step fails, and the deploy stops, when the code throws (its message is shown) or resolves to a number other than 0, read as a command's exit code. In `beforeDeploy`, that is before anything changes. The `name` is what the plan and the log show. A step plugin is just a function that returns such steps.

```ts
import type { StepOption } from '@owvy/ship';

const seedCheck: StepOption = {
  name: 'check the seed data',
  env: { DATABASE_URL: keys.DATABASE_URL_UNPOOLED },
  run: async (step) => {
    step.print('Comparing the seed data with the database');
    return step.runCommand('npm run seed:check', step.env);
  },
};
```

Ship checks a command step before anything changes, such as that you are signed in to its tool. It can't read code, so a code step that runs commands names them: `commands: ['vercel deploy']`.

**Check before it goes live.** With a host that can build a version without showing it, test that build first and only then promote it:

```ts
production: {
  deploy: [
    { run: 'vercel deploy --prod --skip-domain', saveAs: 'DEPLOYMENT_URL' }, // built, but nobody sees it yet
    'npm run test:smoke -- "$DEPLOYMENT_URL"', // fails? the deploy stops and the live site is untouched
    'vercel promote "$DEPLOYMENT_URL"',
  ],
  afterDeploy: 'npm run test:smoke -- https://acme.app',
  rollback: 'vercel promote "$DEPLOYMENT_URL"', // for `owvy-ship rollback` (see Roll back)
},
```

`saveAs` keeps the last line a command prints as an environment variable for the steps after it, `afterDeploy` included. What the command prints still shows, so don't use it for a secret. Ship never rolls back by itself: a check can fail for reasons that have nothing to do with the deploy, such as a timeout, so undoing a live site stays your call ([Roll back](#roll-back)).

**Deploying on another branch.** Some hosts tell deployments apart by their Git branch, such as a Vercel preview deployment of a `preview` branch. The `onBranch` step plugin runs a command with that branch checked out at the commit you are shipping:

```ts
import { onBranch } from '@owvy/ship/plugins';

demo: { deploy: [onBranch({ branch: 'preview', run: 'vercel deploy' })] },
```

It moves origin's `preview` to the commit first (creating it when there is none), switches to it only while the command runs, and leaves your checkout as it was, also when the command fails. The branch only says what is deployed, so when it has commits of its own, such as after deploying a pull request's branch that was then squashed, it is moved all the same; a push someone made meanwhile is never dropped. For a branch people also commit to, `ifDiverged: 'stop'` stops the deploy instead, before anything is checked out.

**Prisma migrations** come as a step plugin, `prismaMigrations`, with two steps. `check`, in `beforeDeploy`, stops the deploy before anything changes when the database's migration history doesn't match the repo: a migration the repo doesn't have, one that failed halfway, or one whose SQL changed since it ran. Migrations the database doesn't have yet are fine. `migrate`, in `deploy`, checks again, then runs `prisma migrate deploy` with `DATABASE_URL` set to `url`. Both refuse a transaction pooler's URL (Neon's, Supabase's on port 6543, or one marked `pgbouncer=true`), which can't hold Prisma's migration lock, and any user in `refuseUsers`, such as your app's own. They read the history where Prisma keeps it (the URL's `schema`, or `public`) with your app's `pg` package, only read it, and never print the URL. A database with tables but no history stops the deploy too: it isn't the one Prisma migrated.

```ts
import { prismaMigrations } from '@owvy/ship/plugins';

const database = prismaMigrations({ url: keys.DATABASE_URL_UNPOOLED, refuseUsers: ['app_user'] });

// in each environment, which reads its own DATABASE_URL_UNPOOLED:
beforeDeploy: [database.check, 'npm test'],
deploy: [database.migrate, 'vercel deploy --prod'],
```

Migrations run before the new code goes live, while the old code still serves, so a migration should only add. Drop a column in a later deploy, once no code reads it. Pass `migrations: 'db/migrations'` when they aren't in `prisma/migrations`.

## Roll back

When a deploy turns out bad, put the one before it back:

```sh
npx owvy-ship rollback <env>                  # the deploy before the live one
npx owvy-ship rollback <env> <tag or commit>  # or the one you name
npx owvy-ship rollback <env> --dry-run        # show what it would do, and do none of it
```

Say how in the environment's `rollback`, with the commands that make an old version live again:

```ts
production: {
  deploy: { run: 'vercel deploy --prod', saveAs: 'DEPLOYMENT_URL' },
  rollback: 'vercel promote "$DEPLOYMENT_URL"',
},
```

These commands get what that old deploy kept with `saveAs`, which ship writes in its deploy tag, and its commit as `SHIP_COMMIT`. So the version that comes back is the one that was live before, without a new build. A deploy recorded before you set `rollback` has nothing kept: ship says so before it changes anything.

Ship shows which pull requests go offline and asks, as a deploy does. Then it runs `rollback`, tags the old commit as live again, runs `afterDeploy` and tells the reporters. Run it again to go further back, or name a newer deploy to go forward. Only you start it: a deploy never rolls back by itself.

Two things stay as they are:

- **The database.** Migrations that ran stay. Ship warns when files from `warnWhenChanged` differ, so old code doesn't meet a new schema unnoticed. Environments in `dependsOn` aren't touched either.
- **The default branch.** It still has the bad change, so revert or fix it there, or the next deploy brings it back.

## Run it in GitHub Actions

Ship runs the same in CI. Answer its question with `--yes`, or `--confirm <env>` for an environment with `confirmByTyping`. This workflow puts a deploy and a rollback behind a **Run workflow** button:

```yaml
# .github/workflows/production.yml
name: Production
run-name: ${{ inputs.action }} production ${{ inputs.to }}
on:
  workflow_dispatch:
    inputs:
      action: { type: choice, options: [deploy, rollback], description: What to do }
      to:
        {
          type: string,
          required: false,
          description: 'Rollback only: a deploy tag or commit (empty: the deploy before)',
        }
concurrency: production # one at a time
permissions: { contents: write } # to push the deploy tag
jobs:
  production:
    runs-on: ubuntu-latest
    environment: production # its secrets, and its approval rule when it has one
    steps:
      - uses: actions/checkout@v7
        with: { fetch-depth: 0 } # ship reads the history and the deploy tags
      - uses: actions/setup-node@v7
        with: { node-version: 24, cache: npm }
      - run: npm ci
      - name: Name who makes the deploy tags
        run: |
          git config user.name 'github-actions[bot]'
          git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
      - if: inputs.action == 'deploy'
        run: npx owvy-ship deploy production --yes
      - if: inputs.action == 'rollback'
        env: { TO: '${{ inputs.to }}' }
        run: npx owvy-ship rollback production ${TO:+"$TO"} --yes
```

Give it the tokens your commands need as `env`, such as your host's and `OP_SERVICE_ACCOUNT_TOKEN`. To deploy on every merge, add `push: { branches: [main] }` to `on` and run the deploy step when `inputs.action != 'rollback'`.

## Keys

List the keys your app uses once, say where they are kept, and let each environment pick its own set:

```ts
// ship.config.ts
import { defineConfig } from '@owvy/ship';
import { onePasswordKeys, vercel } from '@owvy/ship/plugins';

const keys = onePasswordKeys({
  vault: 'Acme',
  items: ['Preview', 'Live'],
  keys: {
    DATABASE_URL: { note: 'Neon, pooled' },
    DATABASE_URL_UNPOOLED: { copy: false }, // only the migration reads it; never sent to Vercel
    STRIPE_SECRET_KEY: { required: ['Live'] }, // fine to be missing in Preview
    NEXT_PUBLIC_POSTHOG_KEY: { required: false },
  },
  // The same value for every environment, kept once.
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

Here preview reads `DATABASE_URL` from the 1Password item `Preview` and production reads it from `Live`. Both read `RESEND_API_KEY` from `Global`. Only the listed keys are read and copied, and anything else in an item is left alone. Item and key names are typed, so `keys.Prevew` is an error in your editor.

```sh
npx owvy-ship env check production   # which keys have no value (required and optional listed apart)
npx owvy-ship env sync production    # show what would change in Vercel, ask, then write it
npx owvy-ship env pull preview       # write .env.local for local work (it must be git-ignored)
```

`deploy` runs `check` and `sync` by itself. Sync only creates and updates; it never deletes. It lists what Vercel holds that isn't in your list, so you can clean up by hand.

Vercel can't show a sensitive value to compare, so `deploy` compares dates instead: it writes a key again only when its 1Password item was edited after Vercel last got it. Editing one field of an item counts for every key in that item. A value someone changed by hand in Vercel stays until the item is edited again, or until `env sync`, which always writes every key.

Each environment picks this with `syncKeysOnDeploy`:

- `'changed'` (the default): only the keys changed since Vercel got them, as above.
- `'all'`: every key on every deploy, like `env sync`, so 1Password always wins over a hand edit in Vercel. It takes a little longer.
- `'never'`: a deploy copies nothing, and you sync with `env sync` when you choose. Deploy still checks that every required key has a value.

`env pull` refuses a value with a `$`: Next.js reads `$NAME` in a `.env` file as another variable, even in single quotes, and Node doesn't, so no way of writing it works for both. Copy that one by hand.

**1Password sign-in:** sign in to the `op` CLI (or unlock the 1Password app with CLI integration on), or set `OP_SERVICE_ACCOUNT_TOKEN`. If you have several 1Password accounts, add `account: 'my'` to `onePasswordKeys`, or set `OP_ACCOUNT`. `op://` secret references (a Slack or Vercel token, a command's `env`) don't use that `account`: set `OP_ACCOUNT`, or write them as `cmd:op read --account my op://vault/item/field`.

**Vercel:** keys are stored as sensitive, so nobody can read them back from Vercel (1Password still has them). `NEXT_PUBLIC_*` keys stay readable, because the browser gets them anyway.

### Deploy from GitHub Actions

In CI, the keys your app runs with are already in Vercel, and its build reads them there. A deploy job only needs the few keys its own steps read, such as the direct database URL for migrations. `envKeys` reads those from environment variables, such as GitHub secrets, so the config can pick where keys come from by where it runs:

```ts
import { envKeys, onePasswordKeys, vercel } from '@owvy/ship/plugins';

const ci = process.env.CI === 'true';

const keys = ci
  ? // In CI: only what the deploy steps read, from GitHub secrets.
    envKeys({ places: ['Preview', 'Live'], keys: { DATABASE_URL_UNPOOLED: {} } })
  : onePasswordKeys({ vault: 'Acme', items: ['Preview', 'Live'], keys: { ... } });

// in each environment:
//   keys: keys.Live,
//   syncKeysTo: vercel({ environment: 'production' }),
//   syncKeysOnDeploy: ci ? 'never' : 'changed',
```

Each environment reads its keys from the variables of the place it picks: `DATABASE_URL_UNPOOLED` of `Live` is `LIVE_DATABASE_URL_UNPOOLED`, so preview and production in one run never read each other's database. `variable: (key, place) => name` names them another way. `shared` keys (one value everywhere, such as a Slack token) are read by their own name. An empty variable counts as missing, which is what GitHub passes for a secret that doesn't exist, so deploy stops before anything changes and lists it.

With `syncKeysOnDeploy: 'never'`, a CI deploy checks its keys and writes nothing to Vercel. Leave it out and a CI deploy writes every key it read to Vercel on each run (environment variables have no edit dates to compare), replacing what 1Password put there. Keys go to Vercel from your machine, with `env sync` or a local deploy, where 1Password is the source. To keep 1Password as the only source in CI too, keep `onePasswordKeys` and give the job a read-only `OP_SERVICE_ACCOUNT_TOKEN` instead.

A deploy job:

```yaml
on: { push: { branches: [main] } }
concurrency: { group: deploy, cancel-in-progress: false } # never two deploys at once
permissions: { contents: write } # ship pushes deploy tags
jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 } # tags and history, for what's pending
      - uses: actions/setup-node@v4
        with: { node-version: 24, cache: npm }
      - run: npm ci && npm i -g vercel
      - run: git config user.name "github-actions[bot]" && git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
      - run: npx owvy-ship deploy production --confirm production
        env:
          VERCEL_TOKEN: ${{ secrets.VERCEL_TOKEN }}
          VERCEL_ORG_ID: ${{ vars.VERCEL_ORG_ID }}
          VERCEL_PROJECT_ID: ${{ vars.VERCEL_PROJECT_ID }}
          PREVIEW_DATABASE_URL_UNPOOLED: ${{ secrets.PREVIEW_DATABASE_URL_UNPOOLED }}
          LIVE_DATABASE_URL_UNPOOLED: ${{ secrets.LIVE_DATABASE_URL_UNPOOLED }}
```

`--confirm production` answers an environment with `confirmByTyping`; `--yes` answers any other. Every key ship reads is masked in the log.

## Release notes on pull requests

Each pull request adds a short note to `changelog/pending/<number>.md`:

```md
- Added a calendar view to bookings.
- Fixed the time zone shown in reminder emails.
```

When people must do something for the change, such as set a new key or run a script, say so in a bullet that starts with `Action needed:`:

```md
- Sign-in emails now come from our own domain.
- Action needed: set EMAIL_FROM in production before deploying.
```

`pending` and `deploy` list those before you answer, and the Slack post shows them right under its summary. They never block a deploy. Ship reads them from the note as it merged, in the pull request's squash commit, never from `HISTORY.md`.

When people can see the change, it also adds up to three screenshots or short clips in `changelog/media/<number>/`, and optionally a `release.md` with a headline and up to three bullets:

```md
# Bookings have a calendar view

- See the whole week at a glance
- Drag a booking to move it
```

Take the screenshots with what your app already uses to drive itself, such as its Playwright or an agent's verify skill, on demo data running locally. The `release-screenshots` skill walks an agent through it.

The limits are fixed, so every release post stays quick to skim: a note has one to five bullets; media is at most three files, images (`.png`, `.jpg`, `.webp`) under 1 MB and clips (`.mp4`, `.mov`, `.gif`) under 5 MB; `release.md` has a headline of at most 60 characters and at most three bullets of 100.

In CI, the shared workflow in [owvy/.github](https://github.com/owvy/.github) checks the note on each pull request and, after a merge, moves it into `changelog/HISTORY.md`:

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

The same check runs locally with `npx owvy-ship changelog check <number>`.

## Report deploys

An environment lists where its deploys are told in `reportTo`. Each is a plugin; ship itself only says how the deploy goes:

```ts
import { githubDeployments, pullRequestComments, slack } from '@owvy/ship/plugins';

const release = slack({ channel: '#release', token: 'op://Acme/Slack release bot/SLACK_BOT_TOKEN' });

export default defineConfig({
  environments: {
    preview: { reportTo: [githubDeployments()] /* ... */ },
    production: { reportTo: [release, githubDeployments(), pullRequestComments()] /* ... */ },
  },
});
```

| Reporter                         | What it does                                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `slack({ channel, token })`      | The release post: what shipped, with screenshots, and one line when a deploy fails ([more](#post-releases-to-slack)). |
| `githubDeployments({ token })`   | A deployment on GitHub: in progress, then live or failed, with a link to the site ([more](#show-deploys-on-github)).  |
| `pullRequestComments({ limit })` | "Live on acme.app" on each pull request a deploy brought live ([more](#show-deploys-on-github)).                      |

Before the question, each reads its token; one that can't is a warning and hears nothing of that deploy. Then it hears the deploy start, go live or fail (also when an environment it depends on fails first, or when `afterDeploy` fails after it is live), and, once `afterDeploy` passes, what shipped. A rollback tells them the same, with what is no longer live in place of what shipped. `npx owvy-ship record` tells them too, for a deploy made some other way. A reporter never fails a deploy: what it throws is a warning.

A reporter is a plain object (`Reporter`, from `@owvy/ship`): a `name`, a `prepare(context)` that resolves to the events it wants (`started`, `stopped`, `shipped`, `rolledBack`), and, for one that posts releases, a `preview(release)` that `pending --preview` and `notify` show. Writing one for Discord, Teams or your own webhook needs nothing else.

## Post releases to Slack

After each deploy of an environment that reports to `slack()`, ship posts one message listing what shipped. Each pull request with screenshots or a `release.md` gets its own reply in the thread, with its pictures. The rest are counted as smaller fixes.

To set it up once:

1. **Create the Slack app from the manifest.** Go to [api.slack.com/apps](https://api.slack.com/apps), choose **Create New App**, then **From a manifest**, and pick your workspace. Paste the manifest below and choose **Create**. It makes a bot called "Release bot" with only the two permissions ship needs: `chat:write` to post and `files:write` to attach screenshots. Rename it if you like. The same file is in the package, at `node_modules/@owvy/ship/templates/slack-app-manifest.json`.

   ```json
   {
     "display_information": {
       "name": "Release bot",
       "description": "Posts what each deploy shipped, with screenshots. Sent by @owvy/ship.",
       "background_color": "#1f2937"
     },
     "features": {
       "bot_user": {
         "display_name": "Release bot",
         "always_online": false
       }
     },
     "oauth_config": {
       "scopes": {
         "bot": ["chat:write", "files:write"]
       }
     },
     "settings": {
       "org_deploy_enabled": false,
       "socket_mode_enabled": false,
       "token_rotation_enabled": false
     }
   }
   ```

2. **Install it.** Open **OAuth & Permissions**, choose **Install to Workspace** and allow it. Copy the **Bot User OAuth Token**, which starts with `xoxb-`.
3. **Keep the token in 1Password,** for example in an item "Slack release bot" with a field `SLACK_BOT_TOKEN`. Don't put it in your code or `.env` files.
4. **Invite the bot to the channel.** In Slack, open the channel (say `#release`) and type `/invite @Release bot`.
5. **Point ship at it** in `ship.config.ts`, for the environments that should post:

   ```ts
   import { slack } from '@owvy/ship/plugins';

   export default defineConfig({
     environments: {
       production: {
         reportTo: [slack({ channel: '#release', token: 'op://Acme/Slack release bot/SLACK_BOT_TOKEN' })],
         /* ... */
       },
     },
   });
   ```

6. **Check it** before the next deploy: `npx owvy-ship pending production --preview` shows the exact post. After a deploy, `npx owvy-ship notify production` shows the post for that deploy and asks before sending it again, which is handy when a post failed.

The channel defaults to `#release`. The token can also come from an environment variable (`env:SLACK_BOT_TOKEN`, the default) or a command (`cmd:pass show slack/release`).

Or name it as a shared key, so it is typed like your other keys and can sit in another vault, such as a bot that several apps share:

```ts
const bot = onePasswordKeys({
  vault: 'Acme',
  items: [],
  keys: {},
  shared: { item: 'Slack release bot', keys: { SLACK_BOT_TOKEN: { copy: false } } },
});

const release = slack({ channel: '#release', token: bot.SLACK_BOT_TOKEN });
```

It must be a `shared` key: one token posts for every environment.

## Show deploys on GitHub

`githubDeployments()` shows each deploy on the repository's page and in the pull request's timeline, with a link to the site and, in GitHub Actions, to the run. If `afterDeploy` fails, it turns to failed ("Live, but ...").

`pullRequestComments({ limit: 50 })` writes one comment on each pull request merged since the last deploy. It comments on none when more than `limit` shipped (50 by default), or on the first recorded deploy. Comments notify people, so add it only where that helps, such as production.

Both sign in with `GITHUB_TOKEN`, or your `gh` sign-in, unless `token` says where the token is (a secret reference or a shared key, as for Slack). In GitHub Actions, pass the token and allow what it writes:

```yaml
permissions: { contents: write, deployments: write, pull-requests: write }
env: { GITHUB_TOKEN: '${{ github.token }}' }
```

## Agent skills

The package includes [Agent Skills](https://agentskills.io) that teach coding agents (Claude Code, Cursor and others) this process:

| Skill                 | What it does                                                                        |
| --------------------- | ----------------------------------------------------------------------------------- |
| `release-notes`       | Adds the changelog note to every pull request, and screenshots for visible changes. |
| `release-screenshots` | Takes the screenshots with the app's own tools on demo data, and checks them.       |
| `ship-deploy`         | Shows what will ship, deploys with `owvy-ship deploy`, and fixes or redoes a post.  |

Add them to your repository with the [skills CLI](https://github.com/vercel-labs/skills) (`npm install -D skills`). Put one of these in the `prepare` script of your `package.json`, so they update with the package on every install:

- **Commit them**, so everyone who contributes gets the same skills and sees their changes in pull requests. Name the agents you use with `-a`, and commit the updated files when you upgrade ship:

  ```json
  "prepare": "skills sync --copy --no-gitignore -a claude-code -y"
  ```

- **Keep them out of git.** This links them from `node_modules` and lists them in `.gitignore`:

  ```json
  "prepare": "skills sync -y"
  ```

Either way, if you deploy with Vercel, add `/.agents` and `/.claude` to `.vercelignore`: the app doesn't need them. The skills CLI sends anonymous usage data unless `DISABLE_TELEMETRY=1` is set.

## Recommended extras

Not part of ship, and all optional. These are what we use with it; pick what fits your app.

- **Mutation testing before production.** [Stryker](https://stryker-mutator.io) changes your code on purpose and checks that a test fails each time, so you learn which tests would never catch a bug. It is slow, so run it only where it counts: on your most important code, in production's `beforeDeploy` (`beforeDeploy: ['npm test', 'npm run test:mutation']`).
- **Smoke tests after deploy.** A few read-only checks against the live site, such as "the home page loads" and "sign-in answers", in `afterDeploy`. They catch a broken deploy in a minute, and ship shows your `rollbackHint` when one fails.
- **Watch the risky files.** `warnWhenChanged: ['prisma/migrations/**', 'vercel.json']` lists those files before every deploy, so a migration never ships unnoticed.
- **Coding skills for your agents.** [pstack](https://github.com/cursor/plugins/tree/main/pstack) is a set of agent skills for careful work, such as `tdd`, `principle-prove-it-works` and `create-verification-skill` (which writes a skill that drives your app like a user does). Install it in Cursor with `/add-plugin pstack`, or in Claude Code with `/plugin marketplace add cursor/plugins` and then `/plugin install pstack@cursor-plugins`.
- **A ready Slack channel.** Set up [Slack posts](#post-releases-to-slack) before the first real deploy, so the team sees each release from day one.

## Reference

### Environment options

| Option             | What it does                                                                                                                                              | Default                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `url`              | Where it runs. Messages name it by its host (`acme.app`), and the Slack post links it.                                                                    | none (named by its key) |
| `deploy`           | The commands that deploy it, in order.                                                                                                                    | none (can't deploy)     |
| `dependsOn`        | Environments deployed first with the same commit, such as preview before production.                                                                      | none                    |
| `beforeDeploy`     | Commands that must pass before anything changes, such as the test suite. They run after the question.                                                     | none                    |
| `afterDeploy`      | Commands that check the live site, such as read-only smoke tests.                                                                                         | none                    |
| `rollback`         | The commands `owvy-ship rollback` runs to put an earlier deploy back ([Roll back](#roll-back)).                                                           | none (can't roll back)  |
| `rollbackHint`     | The command shown (never run) when `afterDeploy` fails. With `rollback`, `owvy-ship rollback <env>` unless you set it.                                    | none                    |
| `confirmByTyping`  | Type the environment's name instead of answering yes.                                                                                                     | `false`                 |
| `anyBranch`        | Deploy from whatever branch is checked out, such as a preview. Without it, deploy needs the default branch, up to date with origin.                       | `false`                 |
| `disabled`         | Stop deploys for now: `true`, or better the reason, such as `'Neon migration until Friday'`. Environments that depend on it stop too.                     | `false`                 |
| `keys`             | The keys it reads, such as `keys.Live` (see [Keys](#keys)).                                                                                               | none                    |
| `syncKeysTo`       | Where its keys are copied before each deploy, such as `vercel({ environment: 'production' })`.                                                            | none                    |
| `syncKeysOnDeploy` | Which keys a deploy copies to `syncKeysTo`: `'changed'` (since it got them), `'all'` (the source always wins) or `'never'` (only `env sync` copies them). | `'changed'`             |
| `reportTo`         | Where its deploys are reported, such as `[slack(), githubDeployments()]` ([Report deploys](#report-deploys)).                                             | none                    |

A step is a command, `{ run, env }` to give a command its own environment variables (in `deploy` also `saveAs`, to keep what it prints for later steps), or code: `{ name, run: async (step) => {}, env }` ([Deploy](#deploy)). An `env` value can be a secret reference, read before anything changes and never printed: `op://vault/item/field` (1Password), `env:NAME` (an environment variable) or `cmd:<command>` (what a command prints). It can also be one of the environment's keys, such as `keys.DATABASE_URL_UNPOOLED`, in `beforeDeploy` too: each environment's `beforeDeploy` reads its own keys, so a check such as `{ run: 'npm run db:check', env: { DATABASE_URL: keys.DATABASE_URL_UNPOOLED } }` can stop a deploy before anything changes. No other command gets the keys' values.

In GitHub Actions, every secret and key ship reads is masked, so a command that prints one by mistake shows `***` in the log.

### Other options

| Option                | What it does                                                                                                                                   | Default     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `warnWhenChanged`     | Paths (git pathspecs) worth a second look before a deploy, such as `['prisma/migrations/**', 'vercel.json']`. A warning only; it never blocks. | none        |
| `defaultBranch`       | The branch deploys come from.                                                                                                                  | `main`      |
| `changelog.directory` | The changelog folder.                                                                                                                          | `changelog` |

The GitHub repository is read from the `origin` remote, or `GITHUB_REPOSITORY` in Actions. A pull request is found from the commit that merged it: a squash merge (`Title (#123)`) or a merge commit (`Merge pull request #123 from …`, with the title in its body). Rebase merges leave no number in Git, so those commits are listed without a pull request.

### Key options

| Option     | What it does                                                                                                        | Default |
| ---------- | ------------------------------------------------------------------------------------------------------------------- | ------- |
| `required` | `true`: every item needs a value. `false`: none does. A list of items, such as `['Live']`: only those do.           | `true`  |
| `copy`     | `false` keeps it out of `syncKeysTo`, for a key only deploy commands read. `env check` and `env pull` still see it. | `true`  |
| `note`     | What it is for. `env check` shows it, and Vercel keeps it as the variable's comment.                                | none    |

### Plugins

| Plugin                                                       | What it does                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `envKeys({ places, keys, shared?, variable? })`              | Reads each key from an environment variable, such as a GitHub secret: `LIVE_DATABASE_URL` for `DATABASE_URL` of `Live`, and `shared` keys by their own name. For CI ([Deploy from GitHub Actions](#deploy-from-github-actions)).                                                                                                                                                                           |
| `onePasswordKeys({ vault, items, keys, shared?, account? })` | Reads the item an environment picks with the `op` CLI. A key is the field with its name. Never writes to 1Password.                                                                                                                                                                                                                                                                                        |
| `onBranch({ branch, run, env?, ifDiverged? })`               | A deploy step that runs a command with another branch checked out at the shipped commit, after moving origin's branch there ([Deploy](#deploy)).                                                                                                                                                                                                                                                           |
| `prismaMigrations({ url, refuseUsers?, migrations? })`       | Two deploy steps, `check` and `migrate`, for an app on Prisma Migrate and Postgres ([Deploy](#deploy)). Reads the database with the app's own `pg`.                                                                                                                                                                                                                                                        |
| `vercel({ environment, readable?, ignore?, token? })`        | Writes to one environment of the Vercel project `vercel link` saved (or `VERCEL_PROJECT_ID`), signed in with `vercel login`, `VERCEL_TOKEN` or `token: 'op://…'`. `readable` changes which keys stay readable (default `NEXT_PUBLIC_*`). The variables a connected Blob store adds (`BLOB_READ_WRITE_TOKEN`, `BLOB_STORE_ID`, `BLOB_WEBHOOK_PUBLIC_KEY`) are never listed as unknown; `ignore` names more. |

### Your own vault or host

Another password manager or host needs nothing from this package beyond its types. `groupedKeys` builds the same shape as `onePasswordKeys` from where each place is and how to read it, and a host is a plain `EnvTarget` object:

```ts
import { groupedKeys, type KeyOptions } from '@owvy/ship';

const dopplerKeys = <const Config extends string, Key extends string>(options: {
  configs: readonly Config[];
  keys: Record<Key, KeyOptions<NoInfer<Config>>>;
}) =>
  groupedKeys({
    name: 'Doppler',
    keys: options.keys,
    places: options.configs,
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

`makeKeys` takes a bare `KeySource` for anything that doesn't fit that shape. A plugin reads environment variables from `context.env`, not `process.env`, and runs programs with `context.exec`, so its tests can pass their own.

### All commands

```text
owvy-ship                                         pick a command from a menu (in a terminal)
owvy-ship init                                    add ship.config.ts and changelog/
owvy-ship deploy <env> [--yes | --confirm <env>]  check, deploy, record, verify and post
owvy-ship deploy <env> --dry-run                  show what deploy would do
owvy-ship deploy <env> --skip-before-deploy       an emergency fix, without beforeDeploy
owvy-ship pending [env] [--preview]               what merged since the last deploy
owvy-ship record <env> [commit]                   tag a deploy made some other way
owvy-ship notify <env> [--yes]                    post what the last deploy shipped again (slack())
owvy-ship env check|sync|pull <env>               check keys, copy them to the host, or write .env.local
owvy-ship changelog check <pr>                    check a pull request's note and media (CI)
owvy-ship changelog build                         move merged notes into HISTORY.md (CI)
owvy-ship --version                               the installed version
```

## Working on ship

`npm run prepublishOnly` runs every check a release needs: lint, types, tests with their coverage floors, the build and a test of the packed package. `npm run test:mutation` runs [Stryker](https://stryker-mutator.io) on the source (it takes several minutes) and fails below its score floor in `stryker.config.mjs`. Run it after changing tests or logic, open `reports/mutation/index.html` to see each change no test caught, and raise the floor when the score goes up. Never lower a floor to get a change through.

## License

MIT
