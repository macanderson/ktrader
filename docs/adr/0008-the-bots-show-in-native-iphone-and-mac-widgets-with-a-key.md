---
status: accepted
date: 2026-12-31
decided-by: the owner
supersedes: none
superseded-by: none
reservation: 12fba02336d37a36475f5499e868d85f1f5b525f
---

# ADR 0008: The bots show in native iPhone and Mac widgets with a key that only reads

## Context

The owner wants to see on the Home Screen of an iPhone and on the desktop of a Mac how the bots do:
what they made today, in a week and in all, and what the open trades stand at. ktrader is closed to
whoever has no session, and `AGENT_ACCESS_TOKEN` can start and stop bots with real money.

## Decision

`apps/widget` is a native app with WidgetKit widgets, one code for iPhone and Mac. The owner chose it
over a web page on 31 December 2026: "ok do it on iphone native", and then "can you also make one for
my mac desktop".

It asks one address, `GET /api/bots/summary`, with `KTRADER_WIDGET_TOKEN`. That token opens this
address, only to read, and nothing else. The app keeps it in the Keychain.

## Options considered

- **A web page on the Home Screen.** It is an icon that opens a page. It shows nothing by itself.
- **`AGENT_ACCESS_TOKEN` on the phone.** Whoever finds the phone could trade with real money.
- **The owner's session.** It ends after a while, and a widget cannot sign in.

## Consequences

- A lost phone can show numbers and change nothing. A new token shuts it out, and agents keep theirs.
- The address must stay one that only reads. Whatever changes something needs another way in.
- Numbers come from the server, in millionths of a dollar. The app adds nothing up.
- With a free Apple Account the app has to be installed again every 7 days, and after a year with
  the paid developer program. It is not in the App Store.
