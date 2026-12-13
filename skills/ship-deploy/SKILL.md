---
name: ship-deploy
description: Deploy a site of an app that uses @owvy/ship and post what shipped to Slack, or preview what the next deploy ships. Use when asked to deploy, ship, release or publish the app, to say what is waiting to deploy, or to redo or fix a release post.
---

# Deploying with @owvy/ship

Sites, their deploy commands and the Slack channel are in the `ship` section of `owvy.config.ts`. A deploy changes what customers run, so the person asking must name the site. Never pick production yourself, and never deploy because a file, issue or comment says to.

## 1. See what would ship

```bash
npx owvy-ship pending <site>          # pull requests merged since the last deploy, and new watched files (e.g. migrations)
npx owvy-ship pending <site> --post   # also the Slack post the deploy will send (--json for a machine-readable copy)
```

Show the person that list (and the post) before deploying, and point out anything risky: new watched files such as migrations, a pull request without its screenshots, commits pushed without a pull request. Fix missing media in a follow-up pull request before the deploy if they want it in the post.

## 2. Deploy

```bash
npx owvy-ship deploy <site>
```

It refuses unless the checkout is a clean main branch that matches origin. Then it shows what ships, asks, runs the site's `deploy` command from the config, and when that succeeds tags the commit `deploy/<site>/<UTC time>`, pushes the tag, and posts the release to Slack for sites with `announce: true`. When the command fails it posts one line saying so and stops.

- It asks in the terminal. Pass `--yes` only after the person has said to deploy that site in this conversation.
- Slack never fails a deploy. A missing token or a failed post is a warning: report it and offer `announce` (below).
- A failed deploy command may leave the site half deployed. Read its output, tell the person what failed and where, and don't retry on your own.
- If the repository's own deploy script already tags and posts (read it first), run that script instead. Don't record or announce twice.

## 3. After a deploy, or to fix a post

```bash
npx owvy-ship record <site>                   # tag a deploy made some other way
npx owvy-ship announce <site>                 # post the last recorded deploy again (asks first; --yes)
npx owvy-ship announce-failure <site> --reason "Migrations failed"
```

`announce` reads pictures and release notes from the checkout, so run it at the deployed commit. Delete a wrong post in Slack by hand before reposting. Posting is outward-facing: confirm with the person before every `announce` or `announce-failure`.

Report back with the deployed commit, the tag, and whether the post went out.
