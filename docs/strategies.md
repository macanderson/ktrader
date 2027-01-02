# Strategies

How ktrader names a strategy, changes it and lets many bots trade it. The code is in
`packages/core/src/strategy`. It is pure: nothing in it reads a clock, a random source or
the network. Other parts of ktrader build on these types.

## The parts

| Part             | What it is                                                                           | File           |
| ---------------- | ------------------------------------------------------------------------------------ | -------------- |
| Body             | What the strategy does: a `Rule` without its size                                    | `body.ts`      |
| Hash             | The name of exactly this body: SHA-256 of one canonical text                         | `canonical.ts` |
| Strategy version | One body with a number. It is never edited                                           | `version.ts`   |
| Channel          | `stable` or `beta`. It points at one strategy version and can point at another later | `follow.ts`    |
| Pin              | The strategy version that one bot trades now, and what it follows                    | `follow.ts`    |
| Size             | How much one bot buys. It belongs to the bot and not to the strategy                 | `sizing.ts`    |

Import a file by its path, for example `@ktrader/core/strategy/body`.

## The body and its hash

`toBody` takes the size out of a rule and `toRule` puts one back in, so the engine still
gets the `Rule` that it knows. Bots of any size can share one body, one hash and one
track record.

Not every size goes with every body. A strategy that buys in turns (`every`) needs a fixed
number of contracts. Check `toRule(body, size)` with `parseRule` when a bot gets its size.

The hash is made from JSON with its keys in order. Prices are rounded to a hundredth of a
cent and dollars to a millionth, which is all that the engine can tell apart. So a price
that was typed with a rounding error makes no new strategy. `toRule` rounds in the same
way: two bodies with one hash always trade the same.

`ruleHash` and `ruleChecksum` stay what they are. The first counts how many rules were
tried, size included. The second also covers what the engine does with a rule, so it can
change when the code does. The content hash covers the body only, and never changes.

## When the shape changes

Every body says in `schemaVersion` in which shape it is written. What is stored is never
rewritten.

- `parseBody` checks a new body strictly, before it is saved.
- `readBody` reads what was saved at any time. It runs one small step for each schema
  version up to today's. It checks that every field is there, but not today's bounds: a
  bound that gets tighter must not stop a bot that trades an older strategy version.
- `contentHash` works on the body as it was stored, with the rounding of its own schema
  version.

Before the first new schema version:

- Give `readBotControl` its own problem for a plan from a newer version, without the advice
  to write the commands anew. Today it says "damaged", and that means off.
- Let the page refuse such a plan until the bot reports that it can read it, as
  `knowsMoney` does for the money settings.

To add a schema version:

1. Raise `SCHEMA_VERSION` and change the fields that `readBody` checks.
2. Add a step to `UPGRADES`. A new field gets the value with which old bodies trade as before.
3. Add the rounding of the new version in `canonical.ts`. Leave the old ones alone.
4. Add an example with its hash to `frozen.ts`. Never change one that is there.

Then update the bot before the web app writes the new schema version, and do not roll
either back afterwards. An older bot takes a new plan for a damaged one: it ends its run and holds its
positions to the result.

A test fails when a frozen hash moves, or when a schema version has no step or no example.

### Rules saved with their size

The bot's plan (`control.json`), its last run (`state.json`), its past runs (`bot_runs`), the
saved rules, the trials and the record of backtests hold a whole `Rule`. They go by the same `SCHEMA_VERSION` and
the same steps. A rule without a `schemaVersion` is at version 1.

- `readRule` runs the steps, then checks the rule like a new one with `parseRule`. An
  unknown field or a number out of bounds is refused, because the bot trades what it reads.
  So before a bound gets tighter, make sure that no saved rule is outside it.
- `ruleToStore` writes a rule that was read back exactly as it was stored. A new rule gets
  its `schemaVersion` from version 2 on.
- The hashes and checksums next to a rule are never worked out again. `ruleChecksum` covers
  every field of today's shape. So after a new field, a run that counts needs its rule
  frozen again.

`packages/db/src/testing/stored.ts` and `apps/web/lib/backtest/server/testing.ts` hold one
stored document for each reader. Never change one that is there. A test fails when it can
no longer be read. Add one when the shape changes.

## Strategy versions

`firstVersion` and `nextVersion` make drafts. `nextVersion` refuses a body with the hash of
the strategy version before it, and a body for another contract type. To go back to an
older strategy version, point the channel at it.

`publishedTs` and `withdrawnTs` are set once each. A withdrawn strategy version is offered
to nobody new. A bot that trades it is not moved to another one.

`minEngineVersion` says which engine a strategy version needs. `ENGINE_VERSION` goes up
when a rule can ask for something that an older engine would leave out or cannot read:
engine 2 knows an order that pays up to the edge, engine 3 an order that bids first, engine
4 a size of any height and any number of buys per contract, engine 5 odds from the
numbers that are learned again each night, engine 6 the market `ladder`, an hour of price
levels, engine 7 a first bid that stands one price step below the offer and a rule with
a highest edge, engine 8 a turn that waits for its minute, engine 9 a stop line
(`exit.stopLine`), and engine 10 a pace (`pace`). `engineNeeded` says which engine a rule needs.

A bot checks its commands with the schema of its own code. With one number or field in the
rule that this schema does not take, the bot can read none of its commands: it goes on by
the last ones it could read, and after a restart it decides nothing. So a bot never gets,
and never trades, a rule that its engine cannot work out:

- The bot says which engine it has in its status (`engine`). One that does not say has
  engine 1.
- The web app assigns a bot no rule that needs a newer engine, and starts it on none
  (`engineGap`). It says which engine the strategy needs and which one the bot has, and
  that the bot is updated first, with "Move both bots" on the Bot page.
- The bot starts no plan that needs a newer engine than its own code has (`planProblem`).

## The stop line

`exit.stopLine` is a price in cents. Once the best bid for the side that a rule holds is at
the line or below it, the rule sells everything it holds on that market, whatever it paid:
an order that fills at once or not at all, up to 5 cents below the bid, asked again every
second until nothing is left (`leaveAtLine` in `packages/core/src/sim/rule-engine.ts`).
After that it buys nothing more on that market.

- It is the one way out before the result that a rule that buys in turns (`every`) can have.
  `exit.stop` counts cents below the price paid, and a rule in turns has no one price.
- The line has to be below `filters.price.min`: `parseRule` refuses a rule that would sell
  what it has just bought.
- Left out, a rule trades as before and keeps its hash. A rule with a line needs engine 9.
- The bot looks every 250 ms and sells at the first look with the bid at the line, also
  while the coin's index is away. A backtest on bars sees the bid only at the end of each
  bar, and sells at that bid: with bars of a minute it sells later and lower than the bot.

The owner decided on 31 December 2026 that the favorites above 98¢ are sold at 65¢, on
paper and with real money: `above-98@3` (`ABOVE_98_STOP_65`). The number is the owner's.
The session that built it could reserve no ADR number, so this paragraph is the record.

## The numbers behind the odds

A rule that goes by an edge can name where the numbers behind its odds come from:
`entry.numbers`. Left out, they are the fixed numbers. `"nightly"` are the numbers that are
learned again each night.

A saved day gets the odds of the nightly numbers from the history job, old days last. A
test of such a rule covers only the days that have them, on the Backtest page
(`apps/web/lib/backtest/nights.ts`) and in the nightly tests
(`packages/live/src/jobs/score-strategies.ts`). Any other day would count as one on which
the rule found nothing.

The field is written only when it is set. So a rule that leaves it out keeps its hash, its
checksum and its place in the catalog, and a test holds that for every strategy version. A
rule that sets it is another strategy with another name, and it needs engine 5.

## Upgrades

Each bot stays on its strategy version until its owner upgrades it. A new strategy version
in a channel is an offer. `dueUpgrade` answers with the strategy version to move to only
when all of this is true:

- the bot follows a channel, and the channel points at a published strategy version of the
  same strategy that was not withdrawn,
- the owner has agreed to exactly this strategy version,
- the bot holds no position and has no order that may still trade.

A position is always closed by the strategy version that opened it.

## The catalog

`packages/core/src/strategy/catalog.ts` is the list of strategies that ktrader offers. A
strategy has strategy versions, counted from 1, and each one has a name, a sentence about it
and a rule. `learned-odds@2` names a strategy version everywhere: in the commands, on the
pages and in the tests.

- **A new idea is a new strategy version**, added at the end. Never change the rule of one
  that exists: its results would then belong to something else.
- **What is in it** stays, because runs, orders and tests name it. The owner deletes from the
  lists, not from here: see "The list and what the owner deletes" below.
- **Any rule can be traded**, also one that is not in the catalog. Commit it on the Backtest
  page, and the Strategies page lists it under "Your own".
- **A bot that was assigned nothing** trades `learned-odds@5`: `defaultPlan` in
  `packages/core/src/bot.ts`. `docs/bot.md` says when a bot takes it.

`versionOf(rule)` finds the strategy version that a rule belongs to, whatever its size.
`runsByStrategy` in `results.ts` sorts a bot's runs by it, and `advanceStrategies` in
`packages/live` follows the strategy versions on Kalshi's prices. `docs/architecture.md`
says how.

## The list and what the owner deletes

Every strategy version is listed, whatever it made, and so is every setup: the owner picks (the
owner's decision of 31 December 2026). No page, no answer to an agent and no form hides one,
marks it down or recommends one unasked. An agent says which is most likely the best when the
owner asks.

The owner deletes what they do not want (`apps/web/app/strategies/deleted.ts`), an agent with
`strategy_delete`. A deleted strategy is in no list to pick from: the Strategies page, the
markets, the forms of the Backtest and the Bot page, the setups that hold it, and the
suggestions. `strategy_restore` or "Deleted" at the end of the page puts it back.

- **A bot that has it keeps it.** Deleting writes one document of the web app and no command.
- **A version stays in the catalog**, and the nights go on testing it, so its results have no gap
  when it comes back. What a bot made with it keeps its name.
- **A saved rule is deleted for good**, out of the database.

## Whether a strategy improves

`trendOf` in `packages/core/src/strategy/trend.ts` holds the last 4 weeks of the followed test
against the 8 before, by what one contract made after fees. It says `improving` or `fading` only
when the difference is larger than chance allows and both parts have 30 trades on 5 days. The
list draws the 12 weeks as small bars (`TrendBars`), the page of a strategy as a chart with the
trades of each bot in the same weeks (`TrendChart`). A week ends on the day of the newest look, in New
York, and not on a Sunday.

## The record of paper and real money against the tests

Once an hour the app writes down what each bot made with each strategy on each series, a line a
day, beside what the test of that strategy had shown when the day began ("The track job" in
`docs/jobs.md`). `@ktrader/core/strategy/track` adds the lines up: what the bot made, what the
test had promised for the same contracts, and whether the bot is ahead of its test, in line with
it or behind (`compareWithTest`). Pages read it with `readTracks`
(`apps/web/app/strategies/tracks.ts`), agents with `strategies_record`.

The numbers of `load.ts` are worked out anew at every look, against the test as it is now. The
record is what was known at the time, so a test that is made again cannot make a bot look better
or worse than it was.

What the bots made is the same in both. The record and the trading pages take each bot by itself
(`EachBot` of `load.ts`), and the Strategies page adds up every bot of a side
(`StrategyRow.coins`). `apps/web/app/strategies/tracks-agree.test.ts` holds `strategies_record`
and `trading_overview` against each other on the same trades.

## The K Profit Score and the K Safety Score

Two numbers from 1 to 100. They sort the list, and never say what a bot trades: a person and
an agent can give any strategy to any bot. `packages/core/src/sim/k-scores.ts`
works them out, from the same test with an account as the rest of the result: 2,000
replays of 90 days, each drawn from the test's days drawn again, so that a short test gives
replays that lie far apart. Where the strategy traded less often in the last four weeks of the
test than in all of it, the replays do too. The same replays with half the edge and with none
stand beside them, and what all of them rest on: `docs/architecture.md`, "In dollars". The
scores are read from the replays with the edge of the test.

- **The K Profit Score** is what the middle replay made of the start: 1 for nothing, 50 for ten times
  the start, 100 for a hundred times or more.
- **The K Safety Score** is the share of replays that ended above the start, lowered by how far the
  middle replay fell from a high on the way.

Everywhere in the app a score has the colour of a traffic light, with a word beside it: from 67 on green and
"Good", from 34 on amber and "Fair", below that red and "Bad" (`scoreTone` in
`packages/core/src/account.ts`). **Before a bot gets a strategy, the app asks once** (`ConfirmStrategies`
in `apps/web/components/strategies/confirm.tsx`): it lists all that the bot would trade then, asset class
by asset class, with both scores beside each strategy on each contract type. Every place where a person
picks a strategy opens it: the page of a version, "Setups", a proposal, the Backtest page and
"Change strategies" on the Bot page, and "New bot" and "Make paper bots" on the Bots page. "Move both bots" has the same list in its own window. A new place
where strategies are picked opens it too (the owner's decision of 31 December 2026). It informs: its button
always works.

A run of the Backtest page with too few days to draw again has none, and neither has a run
from before the scores.

Every strategy of the catalog is tested on every saved dataset without anybody asking
(`docs/jobs.md`, "The scores job"). The Strategies page sorts by those scores inside each
asset class (`shelvesOf` in `apps/web/components/strategies/shelf.ts`). Among equal K Profit
Scores the one that made more stands first (`byKProfit`). Those without scores follow (`byRank` in
`packages/core/src/strategy/rank.ts`): by what one contract made where a strategy traded on
20 days or more, then the rest, which get no place. Each says why it has no scores (`nightLacks`). The page of a version shows the newer of the
nightly test and the last backtest, and says which it is.

**A set of strategies has scores of its own.** Those of its strategies do not tell them: in
a set they share one cash balance and one stake on a market, and the stake of each follows
the edge of its own trades. `runSetBacktest` in `packages/core/src/sim/backtest.ts` trades
them together on the days of the first one, and another one joins on the first day of its
data. The scores job does this for `BEST_SETUPS`, and the list "Setups" shows the
scores. `docs/bot.md` says how a bot trades a set, and `apps/bot/src/parity-set.test.ts` holds
the orders of the two together.

## How a rule buys

The `order` of a rule says how it buys. A strategy version of the catalog that does not buy
in the plain way says so in its name, in the words below.

- **Buys at once, at the price it saw** (`{ kind: "take", maxSlippage: 0 }`). The order asks
  for the price that the rule saw and for no more, so it buys nothing when that price is
  gone by the time the order arrives. It is the right one when a worse price is not worth
  paying.
- **Pays up to 10¢ more** (`maxSlippage: 10`, or any other number of cents). The order may
  pay that much more than the price it saw, never more than the highest price of the rule's
  price filter, and it pays what is offered when it arrives. It is the right one when the
  signals whose price moves on the way are the ones to have.
- **Pays up to the edge** (`upTo: "edge"`, with `maxSlippage: 0`). The order may pay up to
  the highest price that still leaves the edge the rule needs after the fee. It is the right
  one for a rule that must never pay a price at which its odds see no edge, and it misses a
  signal whose price runs past that.
- **Bids first** (`bidFirst: 5`, in seconds, for a rule that buys in turns). The order waits
  at the best bid for that long as a bid that cannot trade at once, then buys what is left
  at once with the limit that the turn decided, without a new look at the signal. It is the
  right one when part of the contracts can be had at the bid, where they cost less.
- **Bids first, just below the offer** (`bidFirst: 5` with `bidAt: "below_offer"`). The same,
  but the bid stands one price step below the offer: 0.1¢ below it under 10¢ and over 90¢ in
  the 15-minute markets, and 1¢ below it between. Where the best bid is there already, the
  bid joins that line. Where the gap is wider, or nobody bids at all, it stands alone and is
  the first to buy. When the offer comes down before the bid arrives, the exchange refuses
  the bid, because it would trade at once, and the turn buys at once instead.
- **Waits** (`{ kind: "wait" }`). The order is a bid at or above the best bid that stays
  until it fills, its time is over or Bitcoin moves against it. It is the right one for a
  rule that should never pay the price on offer, and it buys only when somebody sells to it.

An order that buys at once ends by itself within four seconds. The bid of a rule that bids
first ends at most a second after its wait. What it left is bought in the five seconds after
that wait, or not at all: the limit is from before the bid, and a bot that was away for
longer would buy at odds that nobody has seen. It also has to be sent five seconds before
the next turn.

A rule that bids first needs engine 3, one whose bid stands just below the offer needs
engine 7, and one that pays up to the edge needs engine 2. A
bot with an older engine would refuse the rule and end its run, so it is never given one:
"Strategy versions" above says how.

## The pace of a rule

Every bot hears each change of the book, each trade and each index reading, and can decide, send, move and cancel
within a fraction of a second ("Decisions at every change" in `docs/bot.md`). How often a rule uses that is its
**pace**, and the pace is part of the strategy version (`Rule.pace` in `packages/core/src/rule.ts`): a rule earned what
it earned at the pace it was tested at. The same rule at another pace is a new version with a hash of its own.

| Field     | `turn`                                                         | `change`                                                                  |
| --------- | -------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `entries` | Decides once at the start of each turn (`every`)               | The first change in the turn that the rule wants to buy at takes the turn |
| `exits`   | Looks at the stop line once a turn. A first bid waits its time | Both at every change. A first bid goes as soon as its signal is gone      |

- `perMinute` caps the orders and cancels on one market in a minute. Only what buys is held back, and only as a whole:
  an order goes out when there is room for its cancel too. Sales and cancels always go, and they count.
- `moveBy` (cents) moves a waiting order up once others bid so much more. Without it the order stays.
- A turn stays one purchase at most, and `maxEntries` and `cooldown` count as before, so a faster pace cannot buy one
  window again and again. The change that the faster rule buys at is judged by what is known then, and its last order
  goes out early enough to be over when the next turn begins.
- A rule without `pace` is from before it, and trades as it always did: once a turn, its stop line at every look. The
  field is not written then, so no hash moves. `sim/published-looks.test.ts` holds every published rule to the
  decisions that it made before there was a pace.
- A backtest refuses a rule that follows every change (`barsProblem`): a bar of a minute does not show what happened
  inside it. It is tried on paper, against the same rule in turns.

**With real money a rule at every change waits for its test.** The bot with real money has the same engine, and it
refuses such a rule until that rule has passed side by side with itself in turns. The server refuses to assign or to
start it, `pnpm bot:run` refuses it, and the bot refuses it once more for itself. A run that is on one already, as
after a version from before the gate came back, closes what it holds and opens nothing. Paper and the demo exchange
are open. One function decides: `paceProblem` in `packages/core/src/strategy/pace-gate.ts`. To open it for one rule:

1. Two paper bots trade the rule at both paces, set up alike, until the number of windows that its experiment fixed.
   `bot_review` of the fast one `--against` the slow one gives `windowByWindow`, which is read once, at the end.
2. `experiment_record_result` writes the result down.
3. When it met its bar, a pull request adds the rule's `bodyHash` and the experiment to `PASSED`. It moves no bot.
4. Once that code runs on the bot's server, the version is chosen for the bot like any other.

`pace-test@1` to `@4` are two such pairs: `@1` and `@2` differ only in when they buy, `@3` and `@4` only in when they
get out. They are there to compare paces and nobody says that they earn. Every other rule gets its own version at the
new pace, its own pair and its own line in `PASSED`.

Decided by the owner on 2 January 2027 (no ADR number: cloud session): one engine for paper and real money and no
switch, the pace is part of the version, and this one gate. ADR 0002 says that no limit of the code's own stands
between the owner and a trade. The owner asked for this exception. Turned down: an engine of its own for paper, a
setting of the bot, which would change what a published version does, and a mode that switches itself off under load.

## Waiting for the minute

`learned-odds@14` is `learned-odds@12` with `entry.waitsForMinute` and nothing else: each turn is decided once the odds
have the minute that ends there, one second later at most ("Buying in turns" in `docs/bot.md`). A test on past days always has that
minute, so both make the same there, they share the name of their test (`backtestHash`), and neither is ever proposed in the place of the
other. Where such a test speaks for another version of the strategy, `learned-odds@12` is proposed and never its double. Only two bots on the same windows can tell them apart:

1. Two paper bots that are made together, with the same contracts, stake and money, one on each version. The bot that `learned-odds@12`
   already has is no twin: its account has another size by now, and so have its stakes.
2. `experiment_register` as `waits-for-the-minute`, before the first result: the number of windows (`windowsNeeded`) and the bar.
3. `bot_review` of the one that waits `--against` the other gives `windowByWindow`, read once, at the end. `minuteAgeMs` of a turn
   in the status says whether the wait did its work: near zero with the minute, near 59 seconds without.
4. `experiment_record_result`. Only a version that passed goes into `BEST_VERSIONS` or a setup, in a pull request of its own.

## Favorites above 98¢

`above-98@1`, the rule in `packages/core/src/rules/above-98.ts`, for the 15-minute markets.

- At the end of every minute, from 14 minutes left to 1, it looks at the side that costs more
  than 98¢ and no more than 99.8¢.
- It buys when ktrader's own odds, from the numbers that are learned again each night, beat
  the price after the fee by the edge that the rule asks for. It does not use the blended odds.
- It buys once in a window and holds to the result. The order pays up to the highest price
  that still has that edge. At 99.8¢ the fee leaves too little, so it buys nothing there.
- It needs no engine code of its own. An engine that knows the numbers of each night trades it.

`above-98@2` looks at the same moments and buys by the same odds. Its order bids first, one
price step below the offer, for 5 seconds, and what is left is bought up to the highest price
that had the edge when the turn began. One purchase in a window means a purchase here and not
a try: a turn that bought nothing leaves the next minute free to buy, and one that bought a
part is the purchase of that window.

`above-98@3` buys as `above-98@2` does and has a stop line at 65¢ ("The stop line" below).

Its price band starts where the band of the favorites in "Learned odds" ends. So in a plan with
both as legs, the two never decide at the same price. A contract counts for the leg that sent
the order, also when it filled below that leg's band.

A strategy can name the share of the stake that the editor of a set starts it with
(`startShare` in the catalog). It is only where the form starts. The share is the owner's
setting.

A share below the whole stake can also grow (`PlanMarket.grows`). Then it is where the stake
starts, and the strategy's own trades take it up to a whole stake or down to nothing: see
"Size and limits" in `docs/bot.md`. In the setups of the Strategies page
(`BEST_SETUPS`) every part below a whole stake grows.

## Small edges behind the main rule

`learned-odds@13` is `learned-odds@12` for the edges below that rule's least one: at least 0.5¢
and less than 1¢ (`entry.maxEdge`). What its bid leaves is bought only up to the highest price
that had 0.5¢ of edge when the turn began, because 10¢ more would pay many times what such a
trade can make. On a market with whole cents that is the price on offer.

It is made to stand after `learned-odds@12` in a set, with a small share that grows. The two
never want the same signal: from 1¢ on only the main rule buys, and below it only this one. So
the tally of `learned-odds@13` and its K scores are about small edges alone. Without the highest
edge it would also buy the few percent of the stake that the main rule leaves of each large
edge, because the bid on order counts at its own price and without a fee.

A highest edge says what a rule buys and not what it believes. A rule that sells when the signal
turns still sells when the edge of the other side is above it (`hasTurned` in `rules/signal.ts`).
A rule for the market `ladder` judges each level alone, so where the best level is past the
highest edge it can buy another one.

## Hourly levels above 98¢

`ladder-above-98@1`, the rule in `packages/core/src/rules/ladder-above-98.ts`, for Bitcoin's
hourly price levels (`KXBTCD`). It does what `above-98@1` does, for another market:
`ladder`, one hour with all of its levels. A rule for the market `above` takes each level
for a market of its own.

- **One hour is one market**, because all of its levels settle on one number. The rule has
  one memory, one count of orders (`maxEntries`) and one stake for all of them, kept under
  the ticker of the event (`marketKey` in `rules/ladder.ts`).
- **It trades the last quarter of the hour**, the time of the 15-minute window that closes
  with it (`tradingWindow`). The event that ends at 5 PM in New York is open for days, and
  it is the last quarter there too.
- **Each look is about four levels**: two at or below the strike of that window and two
  above it (`nearestStrikes`). While the window's strike is not known, the rule buys
  nothing.
- **A look picks one level** (`bestStrike` in `sim/ladder-step.ts`): of those that the rule
  may buy, the side with the most cents left after the fee. When two leave the same, YES
  goes before NO, and then the lower level. `stepRule` decides about that one level as about
  any contract.
- **Its odds have the tails of the 15-minute window** (`tailsOf`, `Tails` in
  `pricing/fair-value.ts`). The pages, and rules for the market `above`, get odds of an
  hourly contract with the tails that were fitted for whole hours.
- **It needs a night of its coin and nothing else.** It goes by our own odds alone, so it
  does not wait for a trust that is learned from results of the hourly series.
- **The levels move in whole cents**, so 99¢ is the one price in the band of the rule.

Whoever runs a ladder rule calls `stepLadder`, or `bestStrike` and then `stepRule`, with the
memory of the hour. The bot's part is `apps/bot/src/ladder-hour.ts`.

A test takes the hours out of the levels of `btc-hourly` (`ladderHours` in
`packages/core/src/sim/ladder-hour.ts`) and replays each one as a whole (`ladder-replay.ts`
there). Its trades name the level (`ticker`) and the hour (`market`). Whatever counts markets
counts hours then: the numbers of a test, its checks, the days that are followed, and the one
stake in an account, also beside strategies on the 15-minute windows.
`apps/bot/src/parity-ladder.test.ts` holds the bot to all of that.

The days need the strike of the 15-minute window (`MarketBars.windowStrike`). The history job
saves it, and the learning job reads the windows for it (`docs/jobs.md`). An hour without one
is not tested.

## One version

`/strategies/<version>` (`learned-odds@13`, or `saved:<id>` for a rule of the owner's own) is all
there is about one version (`StrategyView` in `apps/web/components/views/strategy.tsx`), and every
name of a strategy leads there (`versionPath`):

- **What it does**, in a sentence, and the rule in full at the end of the page.
- **Its runs**: every run of any bot that traded it, with its own trades alone, how many it found of
  those that the tests expect, and its profit against the tests. Each leads to the run on the page of
  its bot. `GET /api/strategies/runs`, for agents `strategy_runs`.
- **Its tests**: the next section.

"New bot with it" opens the form for a new bot with this version chosen. Every version has a paper bot of
its own: "Many bots" in `docs/bot.md`.

## The results of a strategy

The page of a version and the Backtest page show one block for a strategy
(`apps/web/components/strategy-results`), so its results read the same everywhere:

- **The test.** What one contract made on average after fees, in dollars, where the true
  average most likely lies, and the days that it covers. The days that `advanceStrategies`
  followed come first. A rule that is not followed shows its newest backtest.
- **Paper and real money.** The same numbers for all paper bots together and for all bots with real
  money together, from every run that traded this rule at any size. In a run of several strategies a trade counts for the
  strategy that ordered it, because the id of every order names it (`listLegTallies` in
  `packages/db`). A stop sells what is held in one order that names no strategy. That sale
  is shared out among the strategies that held it, in the order of the plan (`legRuns` in
  `packages/core/src/strategy/run-legs.ts`). Only runs of the same bot and mode count as holding
  it, so the sale of one account never closes contracts of another.
- **Live against the test.** `compareWithTest` in `compare.ts` holds the two averages
  against each other. A bot is behind or ahead only when the difference is larger than both
  margins together, which add up as squares. With fewer than 30 trades or 5 days on either
  side the page says that there are too few.

"Assign to a bot" (`AssignButtons` in `apps/web/app/strategies/actions.tsx`) puts a strategy
alone on duty, in the place of everything that the bot trades. It asks first in two cases
(`asksFirst`): when that ends the paper run, and when the bot was given another strategy and can
trade both (`canAdd` in `load.ts`). Then it also leads to "Change strategies" on the Bot page,
where a strategy is added beside the others.

`liveStats` gives a bot's trades the numbers of a test: one trade is one market, and a New
York day counts as one observation. `readStrategyResults` in
`apps/web/app/strategies/load.ts` finds the block of every strategy that a bot trades, or of
the rule with a `bodyHash`.

`/backtest?rule=<name>` opens the Backtest page with a rule, by the same name that the
commands use: `version:learned-odds@12` or `saved:<id>`.

## What the last days propose

The page of a version shows what one contract made in the last 7, 28 and 90 days,
in the test of the strategy and in what bots bought on paper and with real money (`recentEdges` in
`packages/core/src/strategy/recent.ts`). What those days propose stands
folded up at the end of the Strategies page.

**The test comes from the backtest engine, and no second one runs with the bot's code.** The
followed days replay every market with one contract an order. The bot is held to that engine
order by order in CI (`apps/bot/src/parity*.test.ts`), so another replay would show the same
again. What no replay can show is what an order really gets: the queue, the depth, and the
delay. The bot's own purchases show that, so they stand beside the test on the same days.

**A proposal** puts another version of the same strategy in its place in a bot's plan
(`proposeSwaps` in `packages/core/src/strategy/propose.ts`). On every coin of the place, the
other version needs:

| Days | What they have to show                                                           |
| ---- | -------------------------------------------------------------------------------- |
| 28   | 30 trades on 5 days, an edge above zero by more than its margin, a larger profit |
| 90   | A profit, and a larger one than the version on duty                              |
| 7    | No loss beyond the margin                                                        |

Both versions are compared over the whole days that both tests hold (`recentPair`), because
a longer test makes more for that alone. They have to share the 28 days in full, and the last
of these days may be three days back at most. So nothing is proposed while a new version is
still tested on the past, or after the nightly job has failed for days.

- **What it does not ask for:** that the difference between the two is larger than chance
  allows. That would wait for months of days, and one press takes a change back. The best of
  many versions also looks better than it is, so expect less than the proposal says.
- **What it never proposes:** a strategy that the bot does not trade, one less, another coin,
  or another share. Two strategies of a set stand side by side and do not replace each other.
  Nor is a version that could buy what another part of the set buys on the same coin
  (`wantTheSame`): `learned-odds@13` stays behind the main rule. Of two that share the edges
  between them, one that waits for its minute (`entry.waitsForMinute`) and one that does not
  can buy in the same turn, because they decide it by other odds. So such a pair is never
  proposed.
- **A strategy without a proposal has a reason.** `judgePlaces`, which `proposeSwaps` takes its
  proposals from, gives each strategy on duty one of the two, so the reason never has a bar of
  its own. "None did clearly better" means that the others were compared and fell short of the
  bar, and it always says how many could not be compared yet, and how many the daily tests
  cannot compare. That is so for a version or a contract type that nothing follows (`isVersionFollowed` in
  `packages/live/src/strategies.ts`), and no waiting helps there. Where it holds for every other
  version or for the one on duty, it is the reason by itself (`never_tested`). Paper bots can
  still tell such versions apart, but only on contracts that a bot can buy: one with no live
  price (an index, a metal) or no odds (Zcash, Near) shows nothing on paper either. "Too few shared days" and tests
  that end "more than 3 days back" mean that nobody can tell yet. The second one wins where
  both are true, because waiting does not mend a nightly job that has stopped. An agent can also
  read that the newest tests are "kept unseen": it gets no sealed day of Bitcoin's 15-minute
  markets, so its tests end before them ("The sealed weeks" in `docs/jobs.md`). The other
  reasons: no version may take the place, the rule is the owner's own, the bot is too old for
  the better version, or the bot, its plan or the tests could not be read.
  `apps/web/app/strategies/no-proposal.ts` writes the words once. The page shows them in one
  line for each bot at its end, and agents read them under `noProposals` in `strategies_list`.
- **Both are about every bot in use with real money, and every paper bot that was not made for one
  version** (`hasProposals` in `apps/web/app/strategies/load.ts`). A bot that was made for a version
  is there to try that one, so it gets neither a proposal nor a reason, and neither does one that
  nobody gave a strategy. An agent reads of the paper bots the main one alone: another one can be
  in a blind test.
- **A proposal moves no bot.** It is worked out when the page is read, and
  nothing is stored. The press sends `assign`, or `assign_set` with everything else of the
  plan as it was (`apps/web/app/strategies/proposals.ts`). It names the plan that it was made
  for, so an old page never undoes a later change ("Which strategy a bot trades" in
  `docs/bot.md`). During a paper run the page asks first. Agents read the same proposals in
  `strategies_list`. An agent, the shepherd among them, may carry one out by itself, as an act of its own
  that is written down (`docs/agent.md`).

## Size and limits

A size is a number of contracts, a sum in dollars or a share of the money. Kalshi takes
orders down to a hundredth of a contract, so a sum buys what it pays for with the fee, to
the hundredth and never more: 10 cents buy 0.15 of a contract at 62 cents. A size of so
many contracts stays that number. The code counts in hundredths everywhere (`Qty` in
`packages/core/src/units.ts`).

The owner's money settings work out what an order asks for (`moneySizer` in
`packages/core/src/money.ts`). When that is more than the limits or the cash allow,
`fitTrade` gives the largest size that fits. Settings that ask for 5 contracts buy 2 for a
bot with a limit of 2. Nothing is sent, with a reason, only when not even a hundredth of a
contract fits, or when a limit leaves less than the owner's smallest trade.

Two kinds of orders do not go through `fitTrade`. A limit that they break refuses them
whole (`apps/bot/src/size-in-rule.test.ts`):

- **The size in the rule trades** (`entrySize`): in a plan that counts as proof, on the demo
  exchange, and while the bot has no money settings. A limit of 2 refuses its 5 contracts,
  and nothing is bought. Only too little cash makes such an order smaller (`afford` in
  `apps/bot/src/trader.ts`).
- **A strategy that quotes both sides** sends two orders at once. One that is made smaller
  alone would be a bet on the other, so neither a limit nor the cash makes one smaller.

`fitTrade` decides the bot's other orders that open something and the example on the Bot
page, and a backtest with money settings is held to it. `apps/bot/src/next-trade.test.ts`
compares all three. It asks `checkOrder`, so there is one place that knows the limits.
`checkOrder` is still the last gate, and looks at every order before it leaves.

## Size and the book

The room that an order has above the price it saw is for a price that has moved on the way.
It is not a way to buy size: a large order would walk up the book and pay that room for
most of its contracts. So the bot holds the size of an order that buys at once against the
book (`withinBook` in `packages/core/src/rules/within-book.ts`):

- The order never asks for more than the book offers at prices that the rule still buys at.
  That is up to the order's limit, and for a rule that goes by an edge no further than the
  highest price that still leaves that edge after the fee.
- The price that the rule saw always counts. The order's limit stays what the rule says.
- The book counts when its best price is the price that the rule saw. Without such a book
  the size that the quote names at that price counts. Without either, nothing is held back.
  The stream has no books of the hourly levels, so there it is always the size of the quote.
- What is offered counts to the hundredth, so the rule also buys less than one contract
  when the book has no more.

A rule that bids first bids for that size too, so what follows the bid never asks for more.
An order that waits takes nothing from the book and keeps its size. So does a run that
counts as proof: its checksum names its size. A backtest has no book and leaves the size as
it is.

## Strategies and packages

`StrategyPackage` in `packages/core/src/platform/strategy.ts` is the file in which a strategy
travels: it can be exported, checked and installed. It holds a whole `Rule`, size included.
The types here say how a strategy is stored, versioned and followed. They fit together like this:

| In the package   | Here                                                           |
| ---------------- | -------------------------------------------------------------- |
| `id`, `version`  | `strategyId`, `n`                                              |
| `rule`           | `toRule(body, size)`, with the size that the strategy suggests |
| `contractTypeId` | `contractTypeId` of the body                                   |
| `checksum`       | `ruleChecksum` of that rule. It is not the content hash        |

## What is left open

ktrader publishes strategies, and an account can have private ones. The package format
would carry a shared one too, but sharing is not built and no launch gate covers it
(`docs/platform.md`, sections 3 and 12).

What customers can build, and in which format, is left open on purpose. Nothing here
decides it.
