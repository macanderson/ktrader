# The factory

It looks for strategies without end: ideas, the cheapest test that can end each, the judge, and what came of it.
This page is for whoever works in it or changes its loop. The judge itself: `docs/architecture.md`, "How far to trust
the judge".

| Part                                       | What it is                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------- |
| `packages/core/src/factory/ledger.ts`      | What each kind of row holds, its states, links, the judge's lines as rows |
| `ledger-check.ts`, `ledger-chain.ts` there | Refuses a row that does not fit its kind. Chains the rows by hashes       |
| `loop.ts`, `loop-wanted.ts` there          | One step of the loop, and which tickets there should be                   |
| `loop-pick.ts` there                       | Which ticket is next, and the money                                       |
| `workers.ts`, `engines.ts` there           | What each kind of worker can do. Whose turn it is to have ideas           |
| `ticket-work.ts` there                     | What a worker is told: role, context, form, limit                         |
| `answers.ts`, `loop-answer.ts` there       | The forms, and the rows that code makes of an answer                      |
| `idea-verdicts.ts` there                   | What the judge's words do to an idea                                      |
| `settings.ts` there, `LOOP`                | Its times and numbers                                                     |
| `packages/db/src/factory-ledger.ts`        | The ledger in Postgres: `factory_ledger` and `factory_link`               |
| `packages/live/src/factory-loop/`          | The settings, the daily copies, who is there, and a worker at a terminal  |
| `packages/live/src/jobs/factory.ts`        | The job: one step of the loop every five minutes                          |
| `packages/capabilities/src/factory.ts`     | What agents and workers call                                              |

## What a worker does

Set `KTRADER_AGENT` to a name of its own: a ticket belongs to that name, and nobody is the critic of an idea of their own.
Two workers in one session need two names.

1. `factory_take {"kind":"session","jobs":["test"]}` gives a ticket. Refused with `no_ticket`: ask again in a few minutes.
2. `factory_read {"id":"…"}` has under `work` all that the ticket says: role, task, context, the form of the answer as
   JSON Schema, and what the run may spend.
3. `factory_report {"id":"…","how":"working","cost":…,"usage":…}` at least every ten minutes. A lease is 15 minutes long.
4. `factory_report` with `done` and `answer` in that form, or with `failed` and the error.

`workOnce` in `packages/live/src/factory-loop/work-once.ts` does these four for any program, and
`apps/web/server/capabilities/factory-worker.test.ts` takes an idea from its card to the verdict with it. When its `done` is refused it
gives the ticket back as failed, with the refusal and what the run has cost. At a terminal:

```sh
KTRADER_AGENT=box pnpm --silent --filter @ktrader/live factory-work --dice
KTRADER_AGENT=critic-1 pnpm --silent --filter @ktrader/live factory-work --jobs critique -- <command>
```

The command gets `work` as JSON on its input and prints `{"answer":…,"cost":…,"usage":…}`. It sees no variable of ours but those
named with `--keep`.

| Job        | Role   | Its answer                                                                 | What code makes of it                                                       |
| ---------- | ------ | -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `ideas`    | author | Cards                                                                      | A new idea for each key that nobody had                                     |
| `critique` | critic | The cheapest test, what ends the idea, days of data                        | The idea gets this test                                                     |
| `test`     | coder  | `dead`, `asleep` or `frozen`, what was found, and the id of its experiment | `found:<idea>`, the new state, links. `frozen` needs the line of the freeze |
| `judge`    | nobody | None: its lines go in with `factory_write`                                 | The next step gives the idea the judge's word                               |
| `learn`    | reader | A lesson, and ideas that follow from it                                    | `learned:<idea>` and its children                                           |
| `repair`   | fixer  | The cause and what was mended                                              | `mended:<ticket>`. The ticket that slept goes on                            |

- **An answer that does not fit is a failure of the ticket.** What was wrong is its error, and the next worker reads it, but for the
  author of ideas. A report from somebody who lost the lease is refused, and nothing of it is written.
- **A worker never writes those rows.** So text from papers, the web or a model gets no further than into the fields of a form, and
  each role says that such text is data.
- **A question about an edge is an experiment of the registry.** A test names it (`experiment:<id>` in the links), and without one its
  answer is refused.
- **`done` without an answer** is taken for a test, ideas and a repair when the ledger has the result already, and never for a
  critique or a lesson.

A worker may die at any moment. Its ticket goes back when the lease ends, and that run of it then counts as the dearest
of its job ("The loop", limits). So do the same work twice without harm: give a row an id that comes from the work, and
read it first. Words of the loop and of the judge with a colon, such as `test:` and `reading:`, are refused in front of
it: a row that took the id of a ticket could never be removed again (`OWN_WORDS` in `ledger.ts`).

Nobody sends a worker a ticket. So the loop needs no address of a worker, and no ticket is lost on the way.

## Who works

`WORKERS` in `workers.ts` says what each kind can do. All have the same way in, and nothing starts one by itself.

| Kind       | Can do                           | How it comes to work                                                                                      |
| ---------- | -------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `session`  | Everything                       | Somebody starts a coding session and gives it the four steps above                                        |
| `shepherd` | `critique`, `learn`, `ideas`     | `SHEPHERD_TAKES_TICKETS=yes` on the server: a ticket wakes it when nothing else does (`docs/shepherd.md`) |
| `stella`   | Everything                       | `coding_start` with the four steps above as the task                                                      |
| `lab`      | `judge`, `test`, ideas by chance | A program without a model, such as `factory-work --dice`                                                  |

- **Who is there is read at every step.** Each `factory_take` leaves the name in `factory/workers.json`, also one that got nothing, and it
  counts for `LOOP.thereMs`. With nobody there all goes on that needs nobody: readings in doubt, sleepers, tickets that wait.
- **A critique is asked for only while somebody is there who can do it** and did not write the idea. When that one has gone, or nobody
  took the ticket for `LOOP.critiqueMs`, it is dropped and the test takes the author's own words.
- **Who sees what.** The author gets the starting point of one engine and nothing that was tried before, so also no error of
  the worker before it: that one can name what was given back. The critic gets the card
  without its author, engine and stated chance. Whoever holds one of these two tickets is refused every other reading of the
  ledger with `blind`, until the report.

## Engines

An engine is where ideas start from (`ENGINES`). `dice` is the control: a program draws rules by chance, and an engine that
does not beat it once `LOOP.engineIdeas` of its ideas have ended keeps the share `LOOP.engineLeast`. The share of the others
follows a score that comes in days: how many of their ideas passed their test and the judge, times how true the
chances were that they stated. An engine that nobody knows yet counts as the middle one.

Decided on 2 January 2027 (no ADR number: cloud session):

- **The score counts words and not standard errors.** The numbers of a reading are locked, so that no author learns from
  held-back days. What is left is the word.
- **How many planted tests an engine solved is not in it.** The batches of the judge say it of the judge and of no engine.
- **Who is there is a document and no table.** Losing it costs one critique, and no migration had to wait for it.
- **Code gives an idea the judge's word.** A worker that froze the program would have to come back for it, and could be gone.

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
- **The judge's own ledger** is a file in git, in the private repository of the research data. A program there sends its lines through
  `factory_write`, and again without harm. `lineAsKept` leaves out what a line says of its run alone.
- **Trades are never copied in.** A link names a run by its address (`ADDRESS`), and whoever counts them goes through
  `withoutRuns`.
- **It lives in our own Postgres,** decided on 2 January 2027 (no ADR number: cloud session): workers on several machines
  write at once, and one transaction with a lock makes each row follow on the last. Lines in a git repository, as the
  judge has them, need a push for each row and a merge for each race. Documents were the other choice: every
  question, such as "was this tried", would read all of them.

## The loop

One step (`stepOf`) gives back the tickets whose lease ran out, wakes what slept, gives ideas the judge's word, drops tickets
that nobody needs any more, marks readings in doubt and asks for what is missing. It is worked out from the ledger alone, so a run that dies leaves
nothing open, and asked twice it does nothing more.

- **Nothing fails for ever in silence.** After three failures in a row a ticket sleeps until its `repair` ticket is
  done. A repair that fails as often is tried again every week.
- **The judge's word reaches the idea by its key.** The newest program with the key of the idea speaks for it. Passed and let in: on
  probation. Passed and not let in: asleep, and only an admission wakes it. Not passed, or stopped later: dead. Broken: tested again.
  In doubt: frozen, whatever it was, until the next reading. Its `killed_by` link stays, as all history does, and the state of the reading
  says that it counts no more. An idea that a test has ended is none of the judge's.
- **The order** is repairs, the judge, a test that was begun, the best new idea, critiques, lessons, new ideas. An idea's chance is the record of
  its engine and of its kind of payer, not its author's word.
- **The limits** are the owner's settings. None is set at first, and null is none. One more ticket has to fit beside those
  that are out. It is taken to cost as much as the dearest run of its job in the last seven days, with all reports of that
  run together. Without one it is 2 dollars and a million tokens, or the whole limit when that is less. When it does
  not fit, repairs and the judge go on. A run may spend what was left
  when it was taken (`limit` in `work`). One that reports more with `working` ends as a failure. What it has spent stays spent.
- **A sleeper wakes** when what it waits for came after it lay down, also when that is over again.
- **A reading that began and has no answer** is asked for after a day, when nobody has a ticket for it.
- **It never starts, stops or changes a bot.** `packages/live/src/jobs/factory.test.ts` fails when the job writes to
  anything but its ledger and `factory/`.
- **It stands still** when it finished no test for two days or had no new idea for a week. `/api/jobs/health` says so, and names the limit when one
  keeps the work in.

`factory_set {"isOn":true,"workers":1,…}` turns it on. `workers` is how many tickets that need a model (`repair`, `critique`, `learn`, most `ideas`) may be
out at once. Off, the job does nothing, and a ticket that is out can still be reported.
