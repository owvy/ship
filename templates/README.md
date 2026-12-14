# Changelog

`HISTORY.md` is the record of what reached production. Only the changelog
workflow (`owvy-ship changelog build`) writes it, after a pull request merges.

## Every pull request

Add `pending/<pull request number>.md` with one to five short `- ` bullets,
plain text only. Check it with `npx owvy-ship changelog check <number>`.

## Pull requests that change what people see

Add up to three screenshots or short clips to `media/<number>/`, and
optionally a `release.md` (`# Headline`, then up to three `- ` bullets). The
deploy posts them to Slack as that pull request's reply in the release
thread. Preview the next post with `npx owvy-ship pending --preview`.
