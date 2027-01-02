# Variables

A variable is one number about a market or an index for each second, read against the asset's own
past. The same code works it out over recorded days and over live events. A variable is no strategy:
nothing trades on one until a new strategy version reads it and somebody chooses that version.

| File                                          | Job                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------- |
| `registry.ts`                                 | The entries: name, version, inputs with their age, units, code. Start here            |
| `trade-variables.ts`, `index-variables.ts`    | More entries: of public trades, of the official index                                 |
| `contract-variables.ts`, `clock-variables.ts` | And: of the contract's own facts and its strike against the index, of the clock       |
| `minute-variables.ts`                         | And: of Kalshi's minute bars, for markets whose book nobody kept                      |
| `book-variables.ts`                           | And: of the book: its own price, imbalance, depth, order flow imbalance               |
| `book-state-variables.ts`                     | And: of its shape: deeper levels, gaps, slope, what many contracts cost, its age      |
| `book-change-variables.ts`                    | And: of what happens in it: changes a second, pulled share, refill, large sizes       |
| `look-back.ts`                                | How far back each of them reads, and from when on a reader that began late is right   |
| `settings.ts`                                 | The numbers behind them: ages, spans, bars, what is big. A file gives them            |
| `view.ts`                                     | All that an entry may look at. Throws `TooFreshError` for what it did not state       |
| `history.ts`, `contract-history.ts`           | One market's and one index's last minutes, and a contract's own facts and minute bars |
| `past.ts`                                     | The tallies of the asset's past days                                                  |
| `day-tallies.ts`                              | What each day adds to them: which seconds and orders count                            |
| `seconds.ts`                                  | The runner: events in, one row out for each second in which a number changed          |
| `events.ts`                                   | What it hears                                                                         |
| `packages/kalshi/src/socket.ts`               | `onMarketEvent`: the bot's messages as these events. `openHub` passes it on           |
| `packages/live/src/variables/`                | The lake's rows as the same events, the job that fills `second`, the parity tests     |
| `lake-rows.ts` there                          | Which rows of the lake a day of an asset needs, from when on, and in which order      |
| `lake-facts.ts`, `lake-minutes.ts` there      | The lake's rows of a contract's own facts and of its minute bars as events            |
| `nightly.ts`, `tallies.ts` there              | The tallies of finished days, made every night and read by a bot                      |

## Add a variable

1. Add an entry to `registry.ts` or to the file of its input, behind all that are there. State the age of each input from `settings.ageSeconds`, and read
   through `view` with times in seconds ago. `unit: "usual"` unless the number is a share. When it reads an input from before its age,
   say from when on in `readsFrom`: `look-back.test.ts` fails otherwise, and says for which column.
2. A change that can change a number is a new `version` beside the old entry, never an edit.
   The number is then a new column, and the tallies have to be made again: they carry the registry's `id`.
   A change of the way seconds are counted for "usual" changes every entry at once. It gets no version but
   other words in `COUNTING` (`past.ts`), which are a part of that `id`: tallies made before are refused. Rows of
   `second` keep the `id` in `extra`. Never put two of them into one table: fill every day again.
   Once a bot reads tallies, the nightly job has to go on making those of its `id` with the code of today: no old entry
   goes, the order of the entries stays, and a new way of counting comes beside `COUNTING` and not in its place.
   `registry.test.ts`, "makes a registry again from the columns that it had", fails otherwise.
3. Run the proof. The first test takes every entry of the registry by itself, the second compares the two paths:

```bash
(cd packages/core && npx vitest run src/variables)   # nothing reads later than its stated age
(cd packages/live && npx vitest run src/variables)   # the bot's path equals the table to the digit
```

## Fill the table

```bash
pnpm --silent --filter @ktrader/live variables fill --settings settings.json \
  --from 2030-01-01 --until 2030-01-02 --tallies old.json --save-tallies new.json < rows > second
```

It reads and writes `JSONEachRow` and opens no store: whoever pipes the rows in answers for which
rows those are. The questions that give them are `packages/live/src/variables/lake/*.sql`, and `lake-events.ts` says
how they have to be sorted. Numbers may come as numbers, as the lake sends them: `parseLakeRow` keeps every digit. Whole UTC days only, oldest first:
each day is measured against the tallies of the days before it. `describe` instead of `fill` prints
what each column means. A second without a row is the same as the row before it.

With `ageSeconds.facts` or `ageSeconds.minutes` a market needs rows from long before its day, and `--start` with the moment
at which its books and trades begin. `rowsFor` in `lake-rows.ts` asks for all of it in the right order. Who asks by hand:

- `life-rows.sql` from `LISTED_AHEAD_MS` (32 days) before the start. A contract is described once, when it is listed, and that
  can be a month before it opens. Without that message it has no facts. The question reads one or two blocks of 8,192 rows
  of each day, however many other contracts the day has (`apps/lake/sql/variables-facts.test.mjs`), as long as the month
  lies on the lake's fast disk. Then a day of a series of 15-minute contracts has about 3,000 markets that are known and not
  open yet. They cost about a minute and a half of work for the filled day, measured on made-up listings.
- `minute-rows.sql` from `LONGEST_OPEN_MS` (8 days) before the start, with `still_ns` at the start. Its rows are sorted by the
  moment at which a bar was known, which is `MINUTE_KNOWN_AFTER_MS` after the end of its minute, and not by `recv_ns`.

## Keep the tallies where a bot reads them

`variables nightly` makes the tally of each finished day for each series and index in `variables/settings.json`, and
saves it in the document store for good. `nightly.ts` says when a day is ready, and `tallies.ts` what is saved where.
The workflow `Variables` of `macanderson/ktrader-data` runs it, because the lake answers the judge's login there. What
it cannot make, `/api/jobs/health` names. Nothing is made before somebody says what: give every number of the settings,
and for each asset its first day, the one after the first whole day of the lake.

```bash
echo '{"variables": {...}, "assets": [{"asset": "KXMADEUP15M", "of": "market", "since": "2030-01-02", "skip": []}]}' > kept.json
DOCUMENTS_BUCKET=... AWS_REGION=... pnpm --silent --filter @ktrader/live variables configure --settings kept.json
```

A bot gets them with `readTallies`, which also names the days that are missing: it does not trade on a variable then.

## What a bot asks for and the job does not

- `only` of `createSeconds` names the columns that its model reads. Nothing else is worked out, and `Registry.id` and the
  saved tallies stay those of the whole registry. Never make a smaller registry for it: that one has another id and no tallies.
- `makesTallies: false` when it reads every column. Nothing is counted for a day then. With `only` that is so by itself.
- `looksBack(variable)` and `countsAfter` of `look-back.ts` say from when on a bot that began late has the numbers of the table: once
  it has heard all that happened after that moment. Until then most columns are null by themselves. Those with `withHoles` are not:
  a longer span of the index answers although 1 in 20 of its readings are missing, and then it is another number than the table's.
- `recallIndex(now, readings)` hands it the readings of an index from before its start, or from while its line was down. From then on
  its numbers are those of a reader that heard them, so a span of a day does not cost a day after a restart.
- `renewPast(now)` when a missing day is there at last. `tallies` is asked once a day otherwise, so without it the bot has no
  numbers until the next one. The table of such a bot is filled with `late` of `fillSecondTable`.

**When the variables or their numbers change,** run `configure` again. It adds the new registry beside those that are kept,
and each of them gets its new days, so a bot that runs misses none. Each costs one more reading of the lake a day. Run
`variables forget --registry <folder>` once no bot reads one: `configure` prints the folders. What was saved stays. When the code can no
longer make a registry that is kept, the job and `/api/jobs/health` say so every day.

A question to the lake opens the files of its own ten minutes and no other, so a day costs the same however many days the
lake has (`market-rows.sql`, proven by `apps/lake/variables_test.go`). With 32 streams of books that is about a hundred
files for each table and question, and 150 questions for a day of a series. What that takes against the real bucket is not measured.

## Numbers without a source

`checkSettings` refuses a file without them, and the code has no default, because nobody has measured them:

- `ageSeconds.book` and `ageSeconds.trades`: how old a change of the book and a trade are when a bot
  can use them. `Seconds.arrivals` counts how many came later than the settings say.
- `pastAgeSeconds`: how long after midnight a day's tally is ready. The lake counts a day from three hours after its end,
  and the last of the three nightly runs begins at 13:37 UTC. So 16 hours leave room, and the runs will say what is true.
- `barReachSeconds`: how far back the trades of a volume bar may lie.

Some settings may be left out, and then their variables are not made. So settings from before them still give the registry
that they gave:

- `indexSpansSeconds`: swing, trend, range and move of the index over longer spans. `INDEX_SPANS_SECONDS` are those of the
  price model. They cost about 15 seconds of work for a day of one index. Whoever fills a day gives the rows of the longest
  span before it (`nightly.ts` does), and a bot knows them only once it has heard that long.
- `leadingIndexes`: ids of indexes whose moves stand beside every other index. Whoever fills gives their rows too.

- `ageSeconds.facts`: how old the facts of a contract are when a bot can use them. With it come the variables of the contract
  and of the clock. `createFactsFeed` in `packages/kalshi/src/facts-feed.ts` makes the event `facts` out of Kalshi's messages,
  for the bot's socket and for the reader of the lake alike. **The bot has no facts of a market that was listed before it
  began to listen**, and nobody has compared the fields that it reads with real messages yet.
- `ageSeconds.minutes`: how long after its end a minute bar can be read. With it come the variables of minute bars, and more
  of them with `ageSeconds.facts`. `minuteBar` in `packages/kalshi/src/market-facts.ts` makes the bar of the event `minute`. The
  reader of the lake sends it, **and the bot does not yet**. Give at least `MINUTE_KNOWN_AFTER_MS` of `lake-minutes.ts`, ten
  seconds, which is an assumption too: nothing in the lake says when a bar could be read.
  **The lake has no bars of the days that have books, and none will come by itself.** `candles_1m` is filled by a walk through
  the past (`apps/lake/past`) alone, every walk in `terraform/live/past/main.tf` ends on 5 December 2026, and the tape begins on
  30 December. Until somebody plans a walk for candles of those days (macanderson/ktrader-data#506), the minute columns are null in the table there. The
  nightly job makes no tally without the bars that it reads, those of the evening before too: a registry with this setting
  gets **no tally of a market at all**, not for its books and trades either. So leave it out of the settings of that job until then.
  A minute without a bar is unknown and not silent: who knows that nobody traded in it sends a bar that says so.
- `minuteSpans`: their lookbacks, in whole minutes.
- `stockHours`: when US stocks trade, with the holidays and short days of every year that is filled.

`LEAST_KNOWN` in `index-variables.ts`, how much of a span may be missing, is a proposal and was not measured.

`ageSeconds.index` is 1 second in the tests of the strategies (`TESTED_INDEX_AGE`). The rest is `SOURCED_SETTINGS`.

`DEPTH_CENTS` in `book-variables.ts`, how far behind the best price depth is counted, is a choice and was not measured either.
So are all numbers of `BOOK_CHOICES` in `settings.ts`: which deeper levels have a column, how near to the best price a level
counts for the shape of the book, how many contracts are bought at once, and from which multiple of the usual size on a change
of the book is large. Each is in the name of every column that reads it, which `book-choices.test.ts` proves.

`*_refill_seconds` and `is_*_refilled` take a trade and its change of the book to carry the same millisecond of Kalshi's
clock, and nobody has compared the two. Where the change is dated earlier, they see the book behind the emptied price. An order that empties
a price counts for them from three prices on, which is what `SWEEP_LEVELS` of `../flow/parents.ts` calls a sweep. When the book
was crossed or locked in the millisecond before, nobody knows which price the order took first, so they are null.

## Traps

- The bot reads saved tallies and never its own: it has seen a part of the day. So it makes none (`makesTallies`).
- Whoever connects `onMarketEvent` calls `advance` by a timer as well, or a quiet second comes late.
- What arrives later than its age is missing from that second for good, in the table too: `recv_ns` decides.
- A market is forgotten when it closes, which its ticker says (`closeOf` of `createSeconds`). One whose ticker says
  nothing stays until the job ends, with a row an hour. Give the job one series at a time, not all of Kalshi.
- No tally is made for series that are sealed for agents, nor for one whose name leaves open whether it is (`mayBeSealed`
  in `packages/live/src/jobs/seal.ts`). `fill` leaves out the rows of both, too. A series with a row in
  `packages/kalshi/src/series-rows.ts` says what it is.
- An order is all trades of one side in one millisecond, and a block trade is no order: it is in the `block_` variables alone.
- A market's variables read the index that its facts name. Give the rows of that index to whoever fills the market.
- What moves with the clock or the index is null outside the contract's own time (`whileOpen`). In that time the market has
  a row every second, also when nobody trades it. None of those seconds counts for "usual" by that.
- `book_middle` and `book_log_odds` are Kalshi's own price at the second. The bid and ask that a bot sees at its look are of
  another moment, so a study and a bot that are to have the same number both read these columns.
- `spread_steps` needs the prices that a contract can have, so it is null until somebody sends `facts`.
- `is_book_whole` is 0 and not null after a gap, and null before the first whole book that a reader hears. A crossed book is
  whole, and its fault has a flag of its own (`is_book_crossed`).
- `book_age` and all `seconds_since_*` move every second, so with them a market has a row every second for `barReachSeconds`
  after its last change, although nothing happens in it. None of those seconds counts for "usual" by that.
- After a gap a book counts only from its next whole one, and trades only from the next `complete`.
  The facts of a market count only from its next `facts`. The reader of the lake sends their gap at each hole of the
  recording and when the other machine goes on, and then **every market that was listed before has no facts in the table until
  Kalshi says all of it again**, which for most is never. **The bot's socket does not send that gap yet**: it has to, or the
  table and the bot differ after a hole.
  Everything that looks back across the gap is null.

## Decisions

Made on 31 December 2026 by the agent that built this. No ADR number: cloud session.

- One runner in `packages/core` that hears events, and two thin readers. A query in SQL for the table
  would have been a second engine, and the two would drift apart.
- Second t uses what had arrived by t and happened before t less the stated age. Arrival alone would
  make the lab as fast as the recorder's line, which a bot's is not.
- A value is the raw number divided by the average size of the same variable at the same UTC hour
  of the past days. The raw number is kept beside it. Since 2 January 2027 a second of a market counts for that average only between
  two changes or trades, so neither empty books that wait for their opening nor the silence after the end do.
  `COUNTING` in `past.ts` has the reason and the limits.
- **The guard for fakes** (2 January 2027; no ADR number: cloud session). The factory plants worthless rules among its
  candidates, and a fake gets results that were drawn for it but the real variables. So no fake can show a variable
  that sees too far. Two tests are the only guard against that, and no worthless copies of books and trades are
  built: the age test (`registry.test.ts`, "no variable reads what a bot does not have yet"), which tries every
  entry of the registry against later events, and the parity test (`packages/live/src/variables/parity.test.ts`). They
  look at the code itself and find a fault at once, while a fake finds one only by luck and after a whole batch. A
  copied book would have to follow the drawn results as a real one does, which is a model of the market and one more
  thing to be wrong. Decide again when a candidate's rule can read variables: a fake then has to say at least that
  the judge does not pass one by luck.
- The tallies are documents and no table: one writer, one reader, and a bot needs no database for them. The folder
  has the registry in its name, and the job makes the new days of every registry that its settings name, so a bot keeps
  its past when the variables change (2 January 2027).
- **The tallies of books are not held back** (2 January 2027; no ADR number: cloud session). The lake gives `author` no row of
  a book until its day ended `HOLD_DAYS` ago (`apps/lake/door/README.md`), and a table made from books is held like them. The
  tallies are made from them as `judge` and lie open in the documents the next morning. A bot needs the last seven days
  of them today, and days of a month ago would make another "usual" than the one it trades against. What gets out is,
  for each series and UTC hour, the sum without signs and the count of each variable, and for a day how many orders
  there were of each size: how wide, deep and busy an hour was. No market, second, price, direction or result is in it.
  So they are an input of bots and never one of a study. Whoever writes, searches or freezes a rule reads none of a day that
  is still held. A run whose candidate is to have a first reading must have no right to read `variables/tallies/`, and a
  candidate made by anybody who read a held day there counts as one that saw the held days. Nothing stops a session that may
  read the whole bucket: that is why it is said here. The index is open, so its tallies are no matter of this.
  Decide again when a first reading admits anything by itself: then either the bucket gets a policy for this folder, or
  the tallies of held days a place that only bots can read.
- Volume bars are counted back from the last trade and not on from the open, so a bot that began to
  listen in the middle of a market has the same bars as the table.
