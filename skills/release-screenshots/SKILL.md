---
name: release-screenshots
description: Take the release screenshots for a pull request that changes what people see, with `owvy-ship screenshot`, and check them. Use after a UI change works locally and before marking its pull request ready, or when asked for release pictures.
---

# Release screenshots

A pull request that changes what people see saves one to three pictures in `changelog/media/<number>/`. The deploy posts them to Slack as that change's reply in the release thread, so they are how the team sees the change. The `release-notes` skill has the rules for the folder; this one is how to take them.

## 1. Start the app on demo data

Use the repository's own way to run the app locally with seeded or demo data (its README, CLAUDE.md, or a verify skill). Never take release pictures on production or with a real customer's data. Wait until the page you need actually loads, not just until the port answers.

`ship.screenshots.baseUrl` in `owvy.config.ts` says where the app runs (default `http://localhost:3000`). Apps with several hosts name them under `ship.screenshots.hosts` and pick one with `--host`.

## 2. Take the shot

```bash
npx owvy-ship screenshot <pr-number> /path/of/the/page --size desktop
npx owvy-ship screenshot <pr-number> /booking --size phone --name booking-phone.png
```

- `--size`: `desktop` (1440×900, the default), `tablet` (1180×1024) or `phone` (390×844). Use the size people use that screen at; public pages that work on phones get a `phone` shot.
- `--name`: the file name (default: from the path and size). Reuse a name to replace a shot.
- `--locale`: the browser language, such as `pt-BR`.
- `--full-page`: the whole scrolling page instead of the first screen.

It waits for the network to go quiet and for `ship.screenshots.loadingSelector` (when set) to disappear, takes a sharp shot, and retakes it at normal density when it would be over the size limit. It needs Playwright in the repo (`npm i -D playwright`, then `npx playwright install chromium`), or `ship.screenshots.chromiumPath`.

For a state you can't reach by URL alone (an open dialog, a filled form, a step in a flow), write a short Playwright script in a scratch folder that drives the page with `getByRole` and `getByLabel`, then save the shot into the same folder at 1440×900 or 390×844. A clip (`.mp4`, under 5 MB) is for a flow that a picture can't show.

## 3. Check before committing

- Open every picture and look at it. A spinner, an error, an empty list, a cookie banner or a half-loaded page shows nothing, so retake it.
- Show the change itself, framed so a person skimming Slack gets it: the new screen, the state after the action.
- At most three files. Add `release.md` with a short headline and up to three bullets when the PR title isn't how a user would say it.
- Run `npx owvy-ship changelog check <pr-number>` and commit the folder with the pull request.
