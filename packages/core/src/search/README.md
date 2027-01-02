# The search for strategies

Scores many rules together on saved bars and sends the best through four tiers. Pure: time, days and seeds
are arguments. The loop that runs it is `packages/live/src/search/`, and `docs/search.md` has the whole.

| File                           | What it holds                                                               |
| ------------------------------ | --------------------------------------------------------------------------- |
| `looks.ts`                     | The saved markets as rows: market, look, side                               |
| `variables.ts`                 | What can be known at a look, one column each. **Add a variable here**       |
| `leaks.ts`                     | Finds a variable that knows the future. The test asks it about every one    |
| `rule.ts`                      | A rule as data: conditions, order, exit. One hash for each                  |
| `columns.ts`, `bits.ts`        | The rows at which a condition holds, as bits, worked out once               |
| `outcomes.ts`                  | What a buy at each row comes to, for each way to order and to get out       |
| `score.ts`                     | The trades and the days of one rule                                         |
| `translate.ts`                 | To and from the rule that a bot can trade (`../rule.ts`)                    |
| `parity.ts`, `parity-rules.ts` | The same trades as the backtest, rule by rule                               |
| `plan.ts`                      | What is tried: lanes, axes, cuts, ways. The order of all rules, from a seed |
| `luck.ts`                      | How good the best of many worthless rules looks                             |
| `tiers.ts`                     | **Every bar**, all in one place                                             |
| `confirm.ts`                   | A rule in the real replay: plain, late, and with worse fills                |
| `together.ts`                  | Near-copies, how profits move together, and who gets the places             |
| `coverage.ts`                  | Which combinations were tried, and with what result                         |
| `round.ts`                     | One round through all tiers, in steps that can stop anywhere                |
| `trial.ts`                     | A whole round on made-up days without an edge, or with a planted one        |

Recorded order books are not here. A replay of them would stand beside `confirm.ts`: it takes a rule and days
and gives the same `Confirmed`. Nothing below a minute may be worked out from these bars.
