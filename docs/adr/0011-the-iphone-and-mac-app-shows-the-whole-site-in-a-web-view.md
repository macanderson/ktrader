---
status: accepted
date: 2026-12-31
decided-by: the owner
supersedes: none
superseded-by: none
reservation: c454eb6b4b97b913fc24adb7523f799ecc2a6637
---

# ADR 0011: The iPhone and Mac app shows the whole site in a web view

## Context

The app of `apps/widget` showed the bots' numbers and nothing else. The owner wants "to be able to
access the full site on the ktrader mobile app". The pages already have a layout for phones, with
tabs at the bottom and room for the notch. The site signs its owner in with an access key and a
cookie that lasts 30 days. ADR 0008 gives the widgets a key that only reads.

## Decision

The app opens on the numbers, and "Open ktrader" shows the whole site in a web view. The owner's
answer to that plan on 31 December 2026: "Yes, add it". The site asks for its own sign-in there and
keeps the session itself. The widgets' key never goes to the web view.

## Options considered

- **Every page again in Swift.** Each change would have to be made twice.
- **The site on the Home Screen from Safari.** It works with no code, but it is a second icon.
- **The site as the first screen.** The numbers come faster, also with a bad connection.
- **A session made from the setup code.** The key of the widgets could then trade.

## Consequences

- A phone that is signed in to the site can do whatever the site can. This replaces "A lost phone can
  show numbers and change nothing" of ADR 0008 for the app. It still holds for the widgets' key.
- A change of the site shows in the app at once, with no new build.
- Notifications of the site do not work in there: a web view has no service worker.
- Only `https://ktrader.app` stays in the app (`Shared/Site.swift`). If the site moves, that line moves.
