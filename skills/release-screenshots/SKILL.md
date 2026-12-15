---
name: release-screenshots
description: Take the release screenshots for a pull request that changes what people see, with the app's own browser tools, and check them. Use after a UI change works locally and before marking its pull request ready, or when asked for release pictures.
---

# Release screenshots

A pull request that changes what people see saves one to three pictures in `changelog/media/<number>/`. The deploy posts them to Slack as that change's reply in the release thread, so they are how the team sees the change. The `release-notes` skill has the rules for the folder; this one is how to take them.

ship has no browser of its own. Take the pictures with what the app already uses to drive itself: its verify or run skill, its Playwright setup, or its e2e tests.

## 1. Start the app on demo data

Use the repository's own way to run the app locally with seeded or demo data: a verify skill if it has one, else its README or AGENTS.md. Never take release pictures on production or with a real customer's data. Wait until the page you need actually loads, not just until the port answers.

## 2. Take the shot

Use the app's own tool, in this order:

1. **A verify or run skill** (such as `verify-app` or `verify-<app>`): it knows how to sign in, seed data and reach each screen. Ask it for the screenshot and save the file in `changelog/media/<number>/`.
2. **The app's Playwright**: a short script in a scratch folder (not committed) that opens the page, waits for it, and saves the picture:

   ```ts
   import { chromium } from 'playwright';

   const browser = await chromium.launch();
   const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
   await page.goto('http://localhost:3000/bookings');
   await page.getByRole('heading', { name: 'Bookings' }).waitFor();
   await page.screenshot({ path: 'changelog/media/123/bookings.png' });
   await browser.close();
   ```

   Drive the page with `getByRole` and `getByLabel` to reach a state a URL can't (an open dialog, a filled form, a step in a flow).

Sizes: desktop 1440×900, tablet 1180×1024, phone 390×844. Use the size people use that screen at; public pages that work on phones get a phone shot. Keep the device scale at 1 unless the picture stays under 1 MB at 2. Name files after what they show (`booking-phone.png`); reuse a name to replace a shot.

A clip (`.mp4` or `.mov`, under 5 MB) is for a flow that a picture can't show; Playwright's `recordVideo` makes one.

## 3. Check before committing

- Open every picture and look at it. A spinner, an error, an empty list, a cookie banner or a half-loaded page shows nothing, so retake it.
- Show the change itself, framed so a person skimming Slack gets it: the new screen, the state after the action.
- At most three files: images (`.png`, `.jpg`, `.webp`) under 1 MB, clips (`.mp4`, `.mov`, `.gif`) under 5 MB. Add `release.md` with a short headline and up to three bullets when the PR title isn't how a user would say it.
- Run `npx owvy-ship changelog check <pr-number>`, which checks those limits, and commit the folder with the pull request.
