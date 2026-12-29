# Handoff

What is unfinished in this repository, so that anybody can go on after a session
is cut off. How ktrader works is in `docs/`.

**This folder can be deleted at any time.** The only thing lost is the list of
work that is still open. So:

- Nothing outside this folder may depend on it: no link, script, test or page.
  Only `AGENTS.md` names it, and says that it may be missing.
- It holds open work only. When something is done, delete it here in the same
  pull request. What stays true afterwards belongs in `docs/`, a README or
  `AGENTS.md`.
- A rule, a design or a warning that must outlive the work never goes here.
- This repository is public. Test results, open security weaknesses and customer
  matters go to the private repository `ktrader-data`: start with
  `notes/READ-ME-FIRST.md` and `notes/specs/README.md` there.

| File                         | What is open                                           |
| ---------------------------- | ------------------------------------------------------ |
| This page                    | Next steps, what waits for the owner, what is unproven |
| [`recorder.md`](recorder.md) | The recorder: first-day checks, costs, the move to AWS |
| [`platform.md`](platform.md) | Design questions of the platform for customers         |

## Next steps, in order

1. **Run the paper bot** on a small server in AWS: `docs/bot-on-aws.md` has the
   steps. Then the demo exchange, which needs a demo key. The rule on duty
   trades on paper only, so the demo exchange needs another rule. Freeze the rule
   before the first day that counts.
2. **Move the recorder to AWS**: [`recorder.md`](recorder.md).
3. **The strategy tests** in `ktrader-data/notes/specs`. Each has a plan written
   before its data was opened, and every try goes into `LEDGER.md`. Two tests
   wait for dates: the coin test and the sealed weeks.
4. **17 January 2027.** Run the sealed-weeks test from
   `ktrader-data/notes/specs/SEALED-WEEKS-PLAN.md`, with the rule as it was
   frozen. The owner opened these weeks in the app on 28 December 2026, so it is
   no longer a blind test. Say so in its report. Until then do not use what the
   app shows of them to change the 15-minute rule.

## Waiting for the owner

- The parameters and the stack for the bot: `docs/bot-on-aws.md`.
- The switch of the recorder to AWS: `docs/recorder-on-aws.md`.
- One look at the cron logs in Vercel: `/api/cron/minute` should answer 200 every
  minute.
- A key for Kalshi's demo exchange, for the paper bot.
- One click on each kind of contract link, and a license for the repository.

## Not proven

- The bot's template and script never ran against real AWS. CI builds its image
  and checks that it refuses to start without its keys. The handover during an
  update is tested with made-up time, not with two containers. Its memory limit
  of 768 MB is a guess.
- The bot never traded against live Kalshi prices, and `apps/bot/src/main.ts`
  was started once by hand and has no test.
- The demo exchange is proven against the stand-in only. Nobody knows yet whether
  Kalshi's own behaves the same (answers, timing, order groups, rate limits), or
  whether it lists the Bitcoin markets this bot trades, with the same tickers and
  an index feed. Watch the first demo run, with small limits.
- The Bot page never ran against a real bot, Vercel Blob or Neon. Its tests use
  an in-memory store and documents written by the database package's own writers.
- That a ping keeps prices young in a quiet market is tested against stand-ins,
  not against the real Kalshi.
- `lossStop` is covered by unit tests only, not by the test with the unreliable
  exchange.
- The kept reading of the Flow history (`use cache: remote`) has only run
  without a database.
- Saving settings to an account never ran against the real Neon database. On the
  deployed app, change the bankroll, then open ktrader in a second browser: it
  should show the same amount.
- A plan that leaves a setting out exists in the code and in the gallery only.
- The owner lock was tried on Vercel in production only, not on a preview. The
  state without a key is proven with `VERCEL=1 next start` and with a bare
  `next start`, not on a real deployment.
- The series names of the other coins were not checked against Kalshi. The
  archive names a series without markets in its report under `empty`.
- The journal grows by about 73,000 rows a day, which fills a small database plan
  within weeks. At 900 MB `flushJournal` stops copying.

## Open doubts

- Profit by day depends on the order in which fills are booked.
- A stopped backtest run is not counted as a try. A locked look is used up when
  it starts, not when it ends.
- `runBacktest` has no progress hook and takes no period.
- Flow says "Live prices are not connected" in its page title when prices are
  off, and the Journal's note about held-back weeks is in UTC while Flow's is in
  New York time.
- The Markets tables redraw every second, and their quotes can be up to 15
  seconds old.
- The owner lock has no rate limit: a wrong key costs half a second and nothing
  more. The key is at least 32 characters, so guessing is not practical.
- The Bot page cannot choose the rule, the mode or whether a stop sells what the
  bot holds. It arms the plan the control document holds, and the default plan
  when there is none.
- A refused request from another account is not written to the bot's list of
  commands.
