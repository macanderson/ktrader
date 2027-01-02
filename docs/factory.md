# The factory

It looks for strategies without end: ideas, the cheapest test that can end each, the judge, and what came of it.
This page is for whoever works in it or changes its loop. The judge itself: `docs/architecture.md`, "How far to trust
the judge".

| Part                                       | What it is                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------- |
| `packages/core/src/factory/ledger.ts`      | What each kind of row holds, its states, links, the judge's lines as rows |
| `ledger-check.ts`, `ledger-chain.ts` there | Refuses a row that does not fit its kind. Chains the rows by hashes       |
| `loop.ts`, `loop-pick.ts` there            | Which work there is, who has it, which ticket is next, the money          |
| `settings.ts` there, `LOOP`                | Its times and numbers                                                     |
| `packages/db/src/factory-ledger.ts`        | The ledger in Postgres: `factory_ledger` and `factory_link`               |
| `packages/live/src/factory-loop/`          | The settings, and the daily copies                                        |
| `packages/live/src/jobs/factory.ts`        | The job: one step of the loop every five minutes                          |
| `packages/capabilities/src/factory.ts`     | What agents and workers call                                              |

## What a worker does

Set `KTRADER_AGENT` to a name of its own: a ticket belongs to that name.

1. `factory_take {"jobs":["test"]}` gives a ticket and what to do. Refused with `no_ticket`: ask again in a few minutes.
2. `factory_report {"id":"…","how":"working","cost":…,"usage":…}` at least every ten minutes. A lease is 15 minutes long.
3. `factory_write` with what came of it. A test ends when its idea has left the states `new` and `testing`,
   a reading when its answer is there: that it has begun is no result.
4. `factory_report` with `done` and the ids of those rows in `made`, or with `failed` and the error.

A worker may die at any moment. Its ticket goes back when the lease ends, and that run of it then counts as the dearest
of its job ("The loop", limits). So do the same work twice without harm: give a row an id that comes from the work, and
read it first. Words of the loop and of the judge with a colon, such as `test:` and `reading:`, are refused in front of
it: a row that took the id of a ticket could never be removed again (`OWN_WORDS` in `ledger.ts`).

Nobody sends a worker a ticket. So the loop needs no address of a worker, and no ticket is lost on the way.

## The ledger

- **A row is never changed.** A change of a thing is one more row with the next `rev`, and its newest row is what it is.
  The database refuses every update and delete, and a row that does not follow on the last one.
- **`cost` and `usage` are null when nobody knows them,** never 0. A run with a null in it counts once as the dearest of
  its job, so a limit holds also when a provider says nothing.
- **Writers take turns.** Who decides by what the ledger says does it inside the same lock (`decideInLedger`), so two
  workers at once never take the last free place both.
- **The batch of a month without candidates** is a row of the kind `plant`. Its `form` says which judge it checked, and
  from then on its check counts for that judge like the check of a reading (`CheckLine` in `book.ts`): it can put
  readings in doubt and switch the first reading off. The judge sees it only when its lines come from `linesIn`.
- **The chain** finds a row that was changed or taken out of the middle. That the newest rows were cut off finds
  the daily copy alone, `factory/ledger/<day>.json`, which is only ever made where there is none. The job checks the two
  against each other before anything else, and fails.
- **Trades are never copied in.** A link names a run by its address (`ADDRESS`), and whoever counts them goes through
  `withoutRuns`.
- **It lives in our own Postgres,** decided on 2 January 2027 (no ADR number: cloud session): workers on several machines
  write at once, and one transaction with a lock makes each row follow on the last. Lines in a git repository, as the
  judge has them, need a push for each row and a merge for each race. Documents were the other choice: every
  question, such as "was this tried", would read all of them.

## The loop

One step (`stepOf`) gives back the tickets whose lease ran out, wakes what slept, drops tickets that nobody needs any more,
marks readings in doubt and asks for what is missing. It is worked out from the ledger alone, so a run that dies leaves
nothing open, and asked twice it does nothing more.

- **Nothing fails for ever in silence.** After three failures in a row a ticket sleeps until its `repair` ticket is
  done. A repair that fails as often is tried again every week.
- **The order** is repairs, the judge, a test that was begun, the best new idea, new ideas. An idea's chance is the record of
  its engine and of its kind of payer, not its author's word.
- **The limits** are the owner's settings. None is set at first, and null is none. One more ticket has to fit beside those
  that are out. It is taken to cost as much as the dearest run of its job in the last seven days, with all reports of that
  run together. Without one it is 2 dollars and a million tokens, or the whole limit when that is less. When it does
  not fit, repairs and the judge go on. A ticket that turns out dearer than any before can still pass a limit: what is out
  is not taken back.
- **A sleeper wakes** when what it waits for came after it lay down, also when that is over again.
- **A reading that began and has no answer** is asked for after a day, when nobody has a ticket for it.
- **It never starts, stops or changes a bot.** `packages/live/src/jobs/factory.test.ts` fails when the job writes to
  anything but its ledger and `factory/`.
- **It stands still** when it finished no test for two days or had no new idea for a week. `/api/jobs/health` says so, and names the limit when one
  keeps the work in.

`factory_set {"isOn":true,"workers":1,…}` turns it on. `workers` is how many tickets that need a model (`repair`, `ideas`) may be
out at once. Off, the job does nothing, and a ticket that is out can still be reported.
