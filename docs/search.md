# The search for strategies

A loop that scores many rules on saved days, sends the best of them through four tiers, and writes the
few that are left down as candidates. New markets judge those, each with a paper bot of its own. It never
touches a bot, an order or money.

| Part                                 | Where                                                       |
| ------------------------------------ | ----------------------------------------------------------- |
| Scoring, tiers, luck, independence   | `packages/core/src/search/`, with a `README.md` of files    |
| The loop, what it keeps, its days    | `packages/live/src/search/`                                 |
| The job                              | `/api/cron/search`, `docs/jobs.md` "The search job"         |
| Reading it and telling it what to do | `search_read` and `search_set`, and the Lab's Search page   |
| The plan that runs, and every result | `notes/edge/strategy-search/` in `macanderson/ktrader-data` |

## How a rule is scored

A market of minute bars becomes two rows for each look, one for each side. A variable is one column of
them (`variables.ts`), and a condition is one bit for each row, worked out once and used by every rule
that has it. Joining the bits of a rule gives its buys, and what a buy comes to was worked out once for
each way to order and to get out (`outcomes.ts`). So a rule costs a few passes over bits.

- **The signal is apart from the action.** `when` says at which moments, `order`, `exit` and `most` say
  what is done there.
- **One hash for each rule** (`searchRuleHash`), whatever the order in which its conditions are written. It
  holds the version of every variable: a variable that is worked out in another way is another rule.
- **The same numbers as the backtest.** `parity.ts` replays a rule in both and compares every trade:
  market, moment, side, price, contracts, fee, exit and profit. The tolerance is zero. No count of the
  search is worth anything before that holds, so `search_set` asks for it as a part of the proof.
- **Every variable is asked whether it knows the future** (`leaks.ts`): bars after the decision are
  changed, and the column has to stay as it was.
- **Nothing below a minute.** Bars do not tell what happened inside a minute. A rule that waits at the
  bid is scored and never goes on, because only recorded books can say whether its order was filled.

To add a variable, add it to `VARIABLES` in `variables.ts`. The tests ask it about the future by themselves.

## The plan

`SearchPlan` in `plan.ts`: a seed, a dataset, the days of the search and those of the check, and lanes. A
lane is a base, axes to add to it in singles and pairs, drawn triples, and ways to order and get out. The
same plan gives the same rules in the same order. Singles and pairs come before triples.

- **A plan that began never changes.** Another one has another version.
- **A rule that was scored is never scored again on the same dataset**, in no lane and by no later plan. On
  another series it is another try, and counts as one.
- **The name stands for the content.** `search_set` refuses a changed plan under a version that is there.
- **The results of the check steer nothing.** The next rules come from the seed, not from what won.
- **The lanes take turns.** One with nothing left waits and says so. It does not repeat itself.
- **Each series has its own days**, and `days.ts` is the only door to them. A plan with a day that is not saved does not run. It keeps the sealed weeks
  shut, the locked days, and the days that a registered experiment keeps for itself (`RESERVED`).

## The tiers

`tiers.ts` has every bar with its reason, and `TIERS_VERSION`. They were written before the first search.

1. **Scored.** Every rule counts as a try. A rule passes when it stands above what the best of all rules
   ever scored would reach by luck in 5 of 100 searches.
2. **Replayed**, 50 a round at most. Near-copies go as one. The rule has to earn in the real backtest
   with late orders, with dearer fills and in both halves of the days, and so do the rules beside it.
3. **Checked**, 10 a round and 200 for a dataset at most, each once, on days that chose nothing. Older research has seen those days.
   So this is a filter and no proof.
4. **Candidate**, 5 in any 7 days at most. Only markets that open later judge it (`docs/shepherd.md`, section 3).

**A bot has to be able to trade it.** A strategy rule has one signal and some filters, and most rules of a
search have more than that. So a group of near-copies is spoken for by one that `toRule` can write down,
where one of them passed the bar. A rule without such a form can pass every tier and then waits: its
`waitsFor` says what a bot lacks, and somebody has to write it as a strategy of its own.

**Places go by independence, after the bar and never in its place.** `together.ts` has the formula. A rule
with too few days in common with another is unknown to it, and counts as a near-copy.

## How tries are counted

The backtest counts its own runs on a dataset and asks more of each new one. A search of many thousand
rules in that count would make it useless for everybody else, and left out of every count it would fool us.
So the search has a count of its own:

- **Every rule that was ever scored is in it**, with the ones that lost, over all rounds, plans and lanes.
- **It counts independent tries.** Whole days are drawn again many times, the same for all rules of a
  round, and the best of them in each drawing, set to earn nothing, says how many independent tries the
  round was worth (`luck.ts`). Near-copies add little and different rules add fully.
- **The bar rests on the sum over all rounds** and only rises.
- **The ways to trade a rule count for every rule**, though only the best are tried in all of them.
- **The backtest's count stays as it is.** It tells a person how many looks they took there, and the search
  takes none there: its replays are not saved as runs. Whoever runs a rule of the search in the backtest adds
  one to that count as always, and has to read its result beside the tries of the search (`search_read`,
  `reached`), because the backtest cannot know that the rule was picked from so many.
- **Each round is an experiment** of the registry, written down with its plan, seed and number of rules
  before the first score. Its result is written at the end, with a round that finds nothing too.

Each round lets luck through the first bar at most as often as 5% times its share of all tries so far, so
over many rounds the chance grows slowly, with the logarithm of their number. Two more tiers stand behind it.

## Before it may run

`search_set` refuses to turn it on without a proof about the very plan and tiers that would run
(`loopProblem` in `loop.ts`): at least 20 rules equal to the backtest, at least 100 rounds on made-up days
without an edge of which at most 5% sent a rule on, and a planted edge that was found. `trial.ts` makes
those rounds, and the workflow `strategy-search.yml` of `macanderson/ktrader-data` runs them for a plan. A new
`TIERS_VERSION` or another plan needs a new proof. The days without an edge are free of costs too, so that a rule without an edge earns nothing
and not less: with costs the test would be too easy.

## From a survivor to a paper bot

The loop writes a survivor into the list of candidates, and starts nothing. An agent, such as the
shepherd on its next wake, gives it a paper bot with three calls: `search_read` has the call that commits
its rule (`toCarryOut`), and `bot_create` makes a bot on paper that trades it. Both are acts of their own in the log
of changes. A search that started bots by itself would be a timer that changes what trades.

## What is left open

- **Recorded books.** A replay of them would stand beside `confirm.ts` and give the same `Confirmed`.
- **Contracts that settle together**, as the price levels of an hour. `days.ts` refuses them: many of their
  rows are one bet.
- **Other series.** A plan names one dataset, so each series is a plan with its own days.
