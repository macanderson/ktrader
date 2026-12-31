# match: which Polymarket markets have a twin on Kalshi

The list that the recorder of Polymarket subscribes to, and nothing else is recorded there. It reads both
venues' public lists of markets, pairs them, and writes one row for each Polymarket token that equals one side
of a Kalshi market. It decodes names, rules, times and volume: a price has no field here.

**The owner's decision of 31 December 2026:** "I want to get the polymarket data but only for markets that
have an equivalent in Kalshi. I don't want to track offensive or violent things". Polymarket's data is for
studies: no order ever goes there.

## Three ways, in this order

| Step       | File                                          | What it does                                                                                                                                                                                                                         |
| ---------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Never      | `never.go`                                    | War and attacks, killing and death, assassination, terror, hostages, sexual content, suicide, slurs: by words and by Polymarket's tags, on both venues, before everything else. Sports count as sports, combat sports too            |
| Rules      | `updown.go`, `level.go`, `game.go`, `temp.go` | Families that need no judgement. Each rule sorts both venues' markets into buckets and pairs inside one. `match.go` holds the `rule` type and runs them                                                                              |
| Candidates | `candidates.go`, `answers.go`, `model/`       | The rest: a close within 3 days and half of the words in common, then a model says `same`, `near` or `no`. The answer is stored in `answers.jsonl` and never asked twice. The model's own check for a blocked topic is the last word |

A market that a rule's family claims never goes to the model, with or without a twin.

| Family   | Pairs when                                                                              | Kind                                                        |
| -------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `updown` | the coin, the start and the length of the window agree                                  | `near`: Chainlink's average there, CF Benchmarks' here      |
| `level`  | the coin, the moment and the price agree, "above" only                                  | `near`: a Binance candle there, CF Benchmarks' average here |
| `game`   | the league, the day, both teams and the bet agree: winner, draw, spread at a half point | `same`                                                      |
| `temp`   | the city, the day, highest or lowest, and the whole degrees agree                       | `near`: another weather station                             |
| `model`  | the model says so                                                                       | what the model says                                         |

No rule names a Kalshi series: they read titles, rules, strikes and the event's `product_metadata`.

## The row

`Row` in `match.go`, in the order of the table `match` of the all-data contract: `condition_id`, `asset_id`,
`kalshi_ticker`, `kind`, `differs`, `why`, `checked_by`, `from_ts`, `to_ts` (milliseconds). Three more fields
land in the table's `extra`: `kalshi_side` (`yes` or `no`: the side of the Kalshi market that this token
equals), `family` and `outcome`. A two-way market gives two rows, a winner market with three outcomes one for each team.

## Run it

```bash
cd apps/tape
go run ./match/cmd/match run -dir <folder>      # needs no key
go run ./match/cmd/match check -dir <folder>    # counts the second agent's answers, exit 1 when the proof fails
```

`run` writes into the folder, and prints counts only:

| File            | Holds                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------ |
| `match.jsonl`   | the whole list as it stands, replaced in one step. `match.ReadJSONL[match.Row]` and `match.AssetIDs` read it |
| `tape/<ns>.tsv` | the same rows as tape lines, `<time of the run in ns>\t<row>`, for the lake                                  |
| `answers.jsonl` | every answer of the model. Keep it: it is why no pair is asked twice                                         |
| `waiting.jsonl` | candidates that no model has seen yet                                                                        |
| `sample.jsonl`  | 300 pairs drawn over all families (`-sample`, `-seed`), with the words of both markets                       |

Flags: `-poly-events` and `-kalshi-events` read saved lists (one event of the API on each line) and ask
nobody. `-leave-out` names Kalshi series whose volume the summary does not count: those a plan keeps shut.
Their rows stay in the list, because a row holds no price.

The model is asked only when `MATCH_MODEL_KEY` is set. `MATCH_MODEL` (default in `model/model.go`),
`MATCH_MODEL_ENDPOINT` and `MATCH_MODEL_EFFORT` mirror `Provider` of `packages/agent/src/provider.ts`.
Only Anthropic's API is spoken.

Kalshi's short windows are open for minutes, so a list holds their twins only when it is made inside the window.

## The proof

`check.go`. A second agent that did not write the rules reads `sample.jsonl` and writes `checked.jsonl`, one
line for each pair: `{"condition_id", "kalshi_ticker", "holds", "blocked", "note", "by"}`. `match check`
fails unless all 300 are answered, every family of the list was drawn, at least 98% of the `same` pairs hold
and none is a blocked topic. `run` prints the share of Kalshi's traded volume with a twin, in contracts. The
lists, the sample and the share are data of the venues: they stay out of this repository.

## Limits it lives with

- Two games of the same teams in one league on one day cannot be told apart and are not paired.
- Totals (over and under) are not paired: no rule reads Kalshi's wording of them yet.
- Price ranges of coins, hourly windows and leagues outside `leagues` in `game.go` go to the candidates.
- A level pairs only when both venues settle at the same moment. Daily levels settle hours apart and are no twins.
- The never list errs to the side of keeping out: a film with a war in its name stays out too.
