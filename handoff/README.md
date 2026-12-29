# Handoff

What is unfinished in this repository, so that anybody can go on after a session
is cut off. How ktrader works is in `docs/`.

**This folder can be deleted at any time.** The only thing lost is the list of
work that is still open. So:

- Nothing outside this folder may depend on it: no link, script, test or page.
  Only `AGENTS.md` names it, and says that it may be missing.
- It holds open work only, and every line names its issue. When something is
  done, delete it here in the same pull request. What stays true afterwards
  belongs in `docs/`, a README or `AGENTS.md`.
- A rule, a design or a warning that must outlive the work never goes here.
- This repository is public. Test results, open security weaknesses and customer
  matters go to the private repository `ktrader-data`: start with
  `notes/READ-ME-FIRST.md` and `notes/specs/README.md` there.

An issue holds the details and a prompt to start from. "data" before a number
means the private repository `ktrader-data`, and "contracts" means
`ktrader-contracts`. All open work, in order, is in [data #117](https://github.com/macanderson/ktrader-data/issues/117). This folder holds
only what someone who works in this repository should know first.

| File                         | What is open                                           |
| ---------------------------- | ------------------------------------------------------ |
| This page                    | Next steps, what waits for the owner, what is unproven |
| [`recorder.md`](recorder.md) | The recorder: the move to AWS, first-day checks, costs |
| [`platform.md`](platform.md) | Design questions of the platform for customers         |

## Next steps, in order

1. **Finish the paper bot's setup on AWS.** The bot runs there and trades on
   paper against live Kalshi prices. The checks after its first days are open:
   [data #21](https://github.com/macanderson/ktrader-data/issues/21). So is the comparison of its first trades in every place that records
   them: [data #85](https://github.com/macanderson/ktrader-data/issues/85).
2. **Freeze the rule** before the first paper day that counts: [data #22](https://github.com/macanderson/ktrader-data/issues/22).
3. **Move the recorder to AWS**: [`recorder.md`](recorder.md), [data #20](https://github.com/macanderson/ktrader-data/issues/20).
4. **17 January 2027.** Run the sealed-weeks test from
   `ktrader-data/notes/specs/SEALED-WEEKS-PLAN.md`, with the rule as it was
   frozen: [data #35](https://github.com/macanderson/ktrader-data/issues/35). The owner opened these weeks in the app on 28 December 2026, so
   it is no longer a blind test. Its plan and its report have to say so: [data #34](https://github.com/macanderson/ktrader-data/issues/34).
   Until the test has run, do not use what the app shows of these weeks to change
   the 15-minute rule.
5. **The studies that need recorded order books** start when enough full days are
   recorded: [data #43](https://github.com/macanderson/ktrader-data/issues/43) and [data #107](https://github.com/macanderson/ktrader-data/issues/107).
6. **The demo exchange**: a rehearsal and a stop drill, [data #70](https://github.com/macanderson/ktrader-data/issues/70). The rule on duty
   trades on paper only, so the demo exchange needs another rule.

## Waiting for the owner

- A yes to the update of the bot's server: [#102](https://github.com/macanderson/ktrader/issues/102). Then a yes to the update of
  the recorder's stack, which brings the bot's alarm: [data #83](https://github.com/macanderson/ktrader-data/issues/83).
- The first paper day that counts: [data #22](https://github.com/macanderson/ktrader-data/issues/22).
- A key for Kalshi's demo exchange: [data #72](https://github.com/macanderson/ktrader-data/issues/72).
- Where a message goes when a scheduled job fails: [data #111](https://github.com/macanderson/ktrader-data/issues/111).
- The sign-in on a preview deployment: [data #58](https://github.com/macanderson/ktrader-data/issues/58).
- A license for the repository: [#95](https://github.com/macanderson/ktrader/issues/95).

## Not proven

- An update of the bot that fails on the real server. The old version should go on
  trading. The bot's memory limit of 768 MB is also still a guess: [data #57](https://github.com/macanderson/ktrader-data/issues/57).
- `apps/bot/src/main.ts` has no test. `lossStop` is covered by unit tests only, not
  by the test with the unreliable exchange: [#96](https://github.com/macanderson/ktrader/issues/96).
- That a ping keeps prices young in a quiet market. It is tested against
  stand-ins, not against the real Kalshi: [data #55](https://github.com/macanderson/ktrader-data/issues/55).
- The demo exchange is proven against the stand-in only. Nobody knows yet whether
  Kalshi's own behaves the same (answers, timing, order groups, rate limits), or
  whether it lists the Bitcoin markets this bot trades, with the same tickers and
  an index feed. Watch the first demo run, with small limits: [data #72](https://github.com/macanderson/ktrader-data/issues/72).
- The kept reading of the Flow history (`use cache: remote`) has only run
  without a database: [#98](https://github.com/macanderson/ktrader/issues/98).
- The series names of the other coins were not checked against Kalshi. The
  archive names a series without markets in its report under `empty`: [#98](https://github.com/macanderson/ktrader/issues/98).
- Saving settings to an account never ran against the real Neon database. On the
  deployed app, change the bankroll, then open ktrader in a second browser: it
  should show the same amount: [#57](https://github.com/macanderson/ktrader/issues/57).
- The owner lock was tried on Vercel in production only, not on a preview: [data #58](https://github.com/macanderson/ktrader-data/issues/58).
- The journal can fill a small database plan within weeks. At 900 MB
  `flushJournal` stops copying: [data #86](https://github.com/macanderson/ktrader-data/issues/86).

## Open doubts

- Profit by day depends on the order in which fills are booked: [#81](https://github.com/macanderson/ktrader/issues/81).
- A stopped backtest run is not counted as a try: [#81](https://github.com/macanderson/ktrader/issues/81).
- `runBacktest` has no progress hook and takes no period: [#81](https://github.com/macanderson/ktrader/issues/81).
- Flow says "Live prices are not connected" in its page title when prices are
  off: [#82](https://github.com/macanderson/ktrader/issues/82).
- The Markets tables redraw every second, and their quotes can be up to 15
  seconds old: [#82](https://github.com/macanderson/ktrader/issues/82).
- A refused request from another account is not written to the bot's list of
  commands: [#82](https://github.com/macanderson/ktrader/issues/82).
- Nobody has opened each kind of contract link once to check where it leads: [#82](https://github.com/macanderson/ktrader/issues/82).
- The Bot page cannot choose the rule, the mode or whether a stop sells what the
  bot holds. It arms the plan the control document holds, and the default plan
  when there is none: [#99](https://github.com/macanderson/ktrader/issues/99).
