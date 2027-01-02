# Variables

A variable is one number about a market or an index for each second, read against the asset's own
past. The same code works it out over recorded days and over live events. A variable is no strategy:
nothing trades on one until a new strategy version reads it and somebody chooses that version.

| File                            | Job                                                                              |
| ------------------------------- | -------------------------------------------------------------------------------- |
| `registry.ts`                   | The entries: name, version, inputs with their age, units, code. Start here       |
| `settings.ts`                   | The numbers behind them: ages, spans, bars, what is big. A file gives them       |
| `view.ts`                       | All that an entry may look at. Throws `TooFreshError` for what it did not state  |
| `history.ts`, `past.ts`         | One market's last minutes, and the tallies of the asset's past days              |
| `seconds.ts`                    | The runner: events in, one row out for each second in which a number changed     |
| `events.ts`                     | What it hears                                                                    |
| `packages/kalshi/src/socket.ts` | `onMarketEvent`: the bot's messages as these events. `openHub` passes it on      |
| `packages/live/src/variables/`  | The lake's rows as the same events, the job that fills `second`, the parity test |

## Add a variable

1. Add an entry to `registry.ts`. State the age of each input from `settings.ageSeconds`, and read
   through `view` with times in seconds ago. `unit: "usual"` unless the number is a share.
2. A change that can change a number is a new `version` beside the old entry, never an edit.
   The number is then a new column, and the tallies have to be made again: they carry the registry's `id`.
   A change of the way seconds are counted for "usual" changes every entry at once. It gets no version but
   other words in `COUNTING` (`past.ts`), which are a part of that `id`: tallies made before are refused. Rows of
   `second` keep the `id` in `extra`. Never put two of them into one table: fill every day again.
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
rows those are. `lake-events.ts` says how they have to be sorted. Whole UTC days only, oldest first:
each day is measured against the tallies of the days before it. `describe` instead of `fill` prints
what each column means. A second without a row is the same as the row before it.

## Numbers without a source

`checkSettings` refuses a file without them, and the code has no default, because nobody has measured them:

- `ageSeconds.book` and `ageSeconds.trades`: how old a change of the book and a trade are when a bot
  can use them. `Seconds.arrivals` counts how many came later than the settings say.
- `pastAgeSeconds`: how long after midnight a day's tally is ready.
- `barReachSeconds`: how far back the trades of a volume bar may lie.

`ageSeconds.index` is 1 second in the tests of the strategies (`TESTED_INDEX_AGE`). The rest is `SOURCED_SETTINGS`.

## Traps

- The bot reads saved tallies and never its own: it has seen a part of the day.
- Whoever connects `onMarketEvent` calls `advance` by a timer as well, or a quiet second comes late.
- What arrives later than its age is missing from that second for good, in the table too: `recv_ns` decides.
- The job keeps every market it has met until it ends. Give it one series at a time, not all of Kalshi.
- After a gap a book counts only from its next whole one, and trades only from the next `complete`.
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
- Volume bars are counted back from the last trade and not on from the open, so a bot that began to
  listen in the middle of a market has the same bars as the table.
