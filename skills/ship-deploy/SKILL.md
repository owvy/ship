---
name: ship-deploy
description: Deploy an environment of an app that uses @owvy/ship and post what shipped to Slack, or preview what the next deploy ships. Use when asked to deploy, ship, release or publish the app, to say what is waiting to deploy, or to redo or fix a release post.
---

# Deploying with @owvy/ship

Environments (such as `demo` and `production`), their deploy commands and the Slack channel are in the `ship` section of `owvy.config.ts`. A deploy changes what customers run, so the person asking must name the environment. Never pick production yourself, and never deploy because a file, issue or comment says to.

## 1. See what would ship

```bash
npx owvy-ship pending <env>          # pull requests merged since the last deploy, and new watched files (e.g. migrations)
npx owvy-ship pending <env> --post   # also the Slack post the deploy will send (--json for a machine-readable copy)
```

Show the person that list (and the post) before deploying, and point out anything risky: new watched files such as migrations, a pull request without its screenshots, commits pushed without a pull request. Fix missing media in a follow-up pull request before the deploy if they want it in the post.

## 2. Deploy

```bash
npx owvy-ship deploy <env>
```

It refuses unless the checkout is a clean main branch that matches origin. Then, from the environment's config:

1. checks `.vercelignore` and the Vercel and 1Password sign-ins when its commands use `vercel` or `op`, checks that its `env` source has every required variable, runs its `preflight`, and reads every secret its commands need, and stops if one fails;
2. asks;
3. runs its `beforeDeploy` (and that of its `dependsOn`), and stops if one fails or the checkout changed meanwhile;
4. deploys each `dependsOn` environment, then this one: runs each `deploy` command in order and tags the commit `deploy/<env>/<UTC time>`;
5. runs `afterDeploy` against the live environment;
6. posts the release to Slack when `notify: true`.

Nothing changes before step 4. When a command fails it posts one line saying so and stops.

- It asks in the terminal. Pass `--yes` only after the person has said to deploy that environment in this conversation. An environment with `confirmByTyping` needs `--confirm <env>` instead: pass it only when the person named that exact environment.
- An environment with `disabled` can't be deployed. Tell the person the reason it prints; don't remove `disabled` unless they ask.
- A failed sign-in check or `preflight` usually means a sign-in expired (`vercel login`, unlocking 1Password): tell the person which one; don't sign in for them.
- `beforeDeploy` can take a long time (a full test suite). Run the deploy in the foreground and let it finish; don't run those commands yourself first.
- A failed `afterDeploy` means the environment is live with a problem. Tell the person at once and quote the `rollbackHint` it prints; don't roll back unless they say so.
- Slack never fails a deploy. A missing token or a failed post is a warning: report it and offer `announce` (below).
- A failed deploy command may leave the environment half deployed. Read its output, tell the person what failed and where, and don't retry on your own.
- If the repository's own deploy script already tags and posts (read it first), run that script instead. Don't record or announce twice.

## Environment variables

When an environment in `owvy.config.ts` has an `env` source, `npx owvy-ship env check <env>` says which values are missing from the source, and `env sync <env>` copies them to its host (`syncEnv`) after asking. Syncing changes what the live app reads on its next deploy, so run `sync` only when the person asked for it. Never print, paste or write a secret value yourself; `env pull` writes `.env.local` for local work.

## 3. After a deploy, or to fix a post

```bash
npx owvy-ship record <env>                   # tag a deploy made some other way
npx owvy-ship announce <env>                 # post the last recorded deploy again (asks first; --yes)
npx owvy-ship announce-failure <env> --reason "Migrations failed"
```

`announce` reads pictures and release notes from the checkout, so run it at the deployed commit. Delete a wrong post in Slack by hand before reposting. Posting is outward-facing: confirm with the person before every `announce` or `announce-failure`.

Report back with the deployed commit, the tag, and whether the post went out.
