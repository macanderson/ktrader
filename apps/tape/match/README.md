# match: which Polymarket markets have a twin on Kalshi

The list that the recorder of Polymarket subscribes to, and nothing else is recorded there. It reads both
venues' public lists of markets, pairs them, and writes one row for each Polymarket token that equals one side
of a Kalshi market. It decodes names, rules, times and volume: a price has no field here.

**The owner's decision of 31 December 2026:** "I want to get the polymarket data but only for markets that
have an equivalent in Kalshi. I don't want to track offensive or violent things". Polymarket's data is for
studies: no order ever goes there.

## Three ways, in this order

| Step       | File                                          | What it does                                                                                                                                                                                                                                                                                       |
| ---------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Never      | `never.go`                                    | War and attacks, killing and death, assassination, terror, hostages, sexual content, suicide, slurs: by words and by Polymarket's tags, on both venues, before everything else. Sports count as sports, combat sports too: `sportStems`, `sportWords` and `sportPhrases` hold only outside of them |
| Rules      | `updown.go`, `level.go`, `game.go`, `temp.go` | Families that need no judgement. Each rule sorts both venues' markets into buckets and pairs inside one. `match.go` holds the `rule` type and runs them                                                                                                                                            |
| Candidates | `candidates.go`, `answers.go`, `model/`       | The rest: a close within 3 days and half of the words in common, then a model says `same`, `near` or `no`. The answer is stored in `answers.jsonl` and never asked twice. The model's own check for a blocked topic is the last word                                                               |

A token has one twin, or none: of several that a rule finds none is kept, and of several that a judge finds only the
one that is `same`, when just one is (`oneTwin` in `match.go`). `run` prints how many tokens that left without a row.

A market that a rule's family claims never goes to the model, with or without a twin.

| Family   | Pairs when                                                                              | Kind                                                        |
| -------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `updown` | the coin, the start and the length of the window agree                                  | `near`: Chainlink's average there, CF Benchmarks' here      |
| `level`  | the coin, the moment and the price agree, "above" only                                  | `near`: a Binance candle there, CF Benchmarks' average here |
| `game`   | the league, the day, both teams and the bet agree: winner, draw, spread at a half point | `same`                                                      |
| `temp`   | the city, the day, highest or lowest, and the whole degrees agree                       | `near`: hourly reports there, the climate report here       |
| `model`  | the model says so                                                                       | what the model says                                         |

No rule names a Kalshi series: they read titles, rules, strikes and the event's `product_metadata`.
The series that are kept shut come from a file at run time (below).

A game's teams fit by the same short name, or by a name: Polymarket writes "Northfield Owls" where Kalshi writes
"Northfield". A name ties nothing when the longer one adds a word that makes another school (`otherSchool` in
`game.go`: "Northfield State Bears"), or when it has a rival (`noRival`): a second team that the other venue
lists in that league, on whatever day, and that fits as well.

Of Kalshi's list only markets that can still trade are read (`kalshiOver` in `lists.go`): an open event nests
its decided markets too.

## The row

`Row` in `match.go`, in the order of the table `match` of the all-data contract: `condition_id`, `asset_id`,
`kalshi_ticker`, `kind`, `differs`, `why`, `checked_by`, `from_ts`, `to_ts` (milliseconds). `from_ts` is the
later open of the two markets, `to_ts` Kalshi's planned close (`span` in `match.go`): the time in which both
can be open, never less. Polymarket's `endDate` ends no row: for a game it is the planned start, and both venues
trade through the game. Either market can end before `to_ts`, by its result. Three more fields
land in the table's `extra`: `kalshi_side` (`yes` or `no`: the side of the Kalshi market that this token
equals), `family` and `outcome`. A two-way market gives two rows, a winner market with three outcomes one for each team.

`kind` is `same`, `near` or `no`. A row of kind `no` names a pair that an earlier list had and that the matcher takes
back: the never list keeps it out now, or both markets are still listed and a rule or the stored answer no longer pairs
them (`refuted.go`). Only such a row ends a recording at once: a row that merely leaves the list, as when Kalshi
closes, ends nothing. It stays until Polymarket no longer lists the market. `match.Twins` gives a list without them.
To take back what a model said, add a line with the new verdict to `answers.jsonl`: the last line of a pair counts.

## Run it

```bash
cd apps/tape
export MATCH_SEALED=<file>                      # the series that are kept shut (below). Nothing runs without it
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

`match.jsonl` is whole also when the run ends with an error: a judge that is down or a stop signal ends the
asking and nothing else, and every stored answer keeps its rows. A line of `answers.jsonl` that cannot be read
is skipped and its pair asked again, and half a line at its end, left by a write that broke off, is cut off.

Flags: `-poly-events` and `-kalshi-events` read saved lists (one event of the API on each line) and ask
nobody. `-leave-out` names more Kalshi series whose volume the summary does not count. It says how
many series of the lists it left out.

The model is asked only when `MATCH_MODEL_KEY` is set. `MATCH_MODEL` (default in `model/model.go`),
`MATCH_MODEL_ENDPOINT` and `MATCH_MODEL_EFFORT` mirror `Provider` of `packages/agent/src/provider.ts`.
Only Anthropic's API is spoken.

Kalshi's short windows are open for minutes, so a list holds their twins only when it is made inside the window.
A twin has to be on the tape within a minute of its opening, so its row has to be there within 30 seconds of it
(`openWithin` in `cmd/match/main.go`). `run` prints how long it took from the first question to the written list, and from
the second run into a folder on how many new tokens came later than that and the longest time. Every run needs the
folder of the last one, for this and for the rows of kind `no`.

## Series that are kept shut

Which series these are stands nowhere in this repository. The list is a file, `-sealed <file>` or `MATCH_SEALED`,
and `run` and `check` refuse to start without one: no list is never "nothing is kept shut" (decision of 1 January
2027, no ADR number: cloud session). It is the list of `macanderson/ktrader-data`. Its form, with tabs between the
columns and `#` before a comment:

```
series	from	opens_when	source
KXMADEUP15M	2027-01-01T00:00:00Z	<what opens it>	<who says so>
KXSHUT*	2027-01-01T00:00:00Z	<what opens it>	<who says so>
```

`*` at the end means every series that begins so. `sealed.go` shuts a series as a whole and does not wait for
`from`. An error names the number of a wrong line and never its text. Never put a line of the list into this
repository, a pull request or a log. Tests use made-up series.

Kalshi writes the level that a short window has to beat into the event's title, so the words of such a market are
numbers too. Of a series on the list the rows stay in `match.jsonl`, because a row holds names and times and the
recorder needs the tokens. Nothing else of it leaves: no pair is drawn for the sample, `Describe` gives it no word,
no judge is asked about it, it is in no `waiting.jsonl`, and its volume is in no sum. Whoever stores the Polymarket
rows of these twins has to keep them shut by `kalshi_ticker`.

## The proof

`check.go`. A second agent that did not write the rules reads `sample.jsonl` and writes `checked.jsonl`, one
line for each pair: `{"list", "condition_id", "kalshi_ticker", "holds", "blocked", "note", "by"}`, with `list` copied
from the pair. `match check` fails unless the sample is the draw from exactly this `match.jsonl` (`Tied`), all 300
pairs are answered for this `list` and signed in `by`, every family of the list was drawn, at least 98% of the
`same` pairs hold, at least 98% of the `near` pairs hold (the spec names `same`; a `near` row with the sides the
wrong way round is as wrong) and none is a blocked topic. It prints who signed: no code can know that this was not
the writer of the rules. Every run replaces the list and the sample, so a proof has a folder of its own. `run` prints the share of Kalshi's traded volume with
a twin, in contracts with their hundredths, and says how many volumes it could not read. The lists, the sample
and the share are data of the venues: they stay out of this repository.

## Limits it lives with

- Two games of the same teams in one league on one day cannot be told apart and are not paired.
- Totals (over and under) are not paired: no rule reads Kalshi's wording of them yet.
- Price ranges of coins, hourly up or down and leagues outside `leagues` in `game.go` go to the candidates.
- A level pairs only when both venues settle at the same moment and a strike of Kalshi is one of Polymarket's. Hourly
  levels do. Polymarket's daily level settles at noon in New York, so it has a twin only while Kalshi lists that hour.
- The never list errs to the side of keeping out: a film with a war in its name stays out too. It is a list of
  words and cannot know every one: among the candidates the model's own `blocked` is the last guard.
- A team's name that fits two teams of the other venue ties nothing, and neither does a name that one venue
  writes without its "State". Such a game is paired only by the same short names.
