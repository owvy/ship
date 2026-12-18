---
name: release-notes
description: Changelog fragment, release screenshots and release.md for a pull request in a repo that uses @owvy/ship. Use when opening or updating any pull request, and when a change alters what people see.
---

# Release notes for a pull request

This repository records what ships with `@owvy/ship`. Settings are in `ship.config.ts`; the folder below is `changelog/` unless `changelog.directory` says otherwise.

## Every pull request: a changelog fragment

1. Open the pull request first (a draft is fine), so its number is known. Never guess the number.
2. Add `changelog/pending/<number>.md` with one to five `- ` bullets that say what changed, accurate to the code. Bullets only: no heading, date, link, image or HTML.
3. Check it: `npx owvy-ship changelog check <number>`.

When someone must do something for the change to work (set a key, run a script, tell customers), add a bullet that says it: `- Action needed: set EMAIL_FROM in production before deploying.` Ship shows it before the deploy and in the Slack post, so never put a secret value in it, and leave it out when the deploy does it by itself.

Never edit `changelog/HISTORY.md` or another pull request's fragment. The changelog workflow writes fragments into HISTORY.md after merge (`changelog build`), with the final title and merge date.

```md
- Added a weekly summary email for owners.
- Fixed the calendar skipping the last day of the month.
```

## A change people can see: screenshots and release.md

Save, in `changelog/media/<number>/`:

- At least one screenshot, or a short clip for a flow, at most three files. Images are `.png`, `.jpg`, `.jpeg` or `.webp` under 1 MB; clips are `.mp4`, `.mov` or `.gif` under 5 MB.
- Optionally a `release.md` for people skimming Slack: a `# Headline` of at most 60 characters (else the PR title is used), then at most three plain `- ` bullets of at most 100 characters.

```md
# Answer booking requests on your phone

- Accept or decline requests from a phone
- See today's appointments
```

Take them with the app's own tools (its verify skill or its Playwright) on the app running locally with demo or seeded data, never on production or with a real customer's data (the `release-screenshots` skill has the steps). Look at each one before committing it. Keep them few and small: they are committed with the pull request.

A pull request that changes nothing on screen saves no media.

The next deploy posts each pull request with media as its own reply in the Slack release thread; every other pull request is counted as a smaller fix or update. `npx owvy-ship pending --preview` previews that post.
