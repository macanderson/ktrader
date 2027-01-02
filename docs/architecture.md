# Architecture

ktrader watches Kalshi's short contracts on coins, works out its own odds for each one,
compares them with Kalshi's price after fees, and records every prediction with
its real result. A rule that survives testing can be traded by a separate bot.

This document is the contract between the parts as they run today, for one owner. The types it refers to are in
`packages/core/src/*.ts` and are the source of truth. `docs/platform.md` is the design of the product for many
customers, which is being built beside them.

## The parts

```mermaid
flowchart LR
  K[Kalshi API] --> live
  X[Public exchanges] --> live
  live["@ktrader/live<br/>one normalized stream"] --> sse["/api/stream"]
  live --> bot["apps/bot<br/>always on, optional"]
  sse --> worker["Browser worker<br/>runs the engine"] --> ui["Pages"]
  cron["/api/cron/*"] --> store[("S3 + Postgres")]
  store --> ui
  bot --> store
  bot -->|orders| K
  core["@ktrader/core<br/>odds, signals, rules, simulator"] -.-> worker & cron & bot
```

| Package                 | Owns                                                                                  | May import                                      |
| ----------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `packages/core`         | Every number: odds, fees, edges, flow, learning, rules, simulator, limits             | nothing                                         |
| `packages/kalshi`       | Kalshi's wire format, tickers, links, REST and socket clients, signing, order gateway | core                                            |
| `packages/feeds`        | Exchange prices, the Bitcoin index estimate, news and calendar sources                | core                                            |
| `packages/live`         | The hub: one `LiveEvent` stream from Kalshi and the exchanges. Finished markets       | core, kalshi, feeds, db                         |
| `packages/db`           | Storage: Postgres tables, the private store of documents, who is looking              | core                                            |
| `packages/ui`           | Theme, shadcn/ui primitives, the ktrader component kit                                | core (types and formatting)                     |
| `packages/capabilities` | What the backend can do, as contracts. The log of what agents changed                 | core                                            |
| `packages/charts`       | Draws charts for the agent: in a page, in an isolated report and on paper             | core, ui, capabilities                          |
| `packages/reports`      | One template for every report: isolated on a screen, and its pages and PDF on paper   | core, ui, capabilities, charts                  |
| `packages/agent`        | The agent's turn: Stella, and the model of one provider                               | nothing                                         |
| `apps/web`              | Pages, route handlers, the worker, scheduled jobs                                     | everything above, billing, vault                |
| `apps/bot`              | The trading process                                                                   | core, kalshi, feeds, live, db, contracts, vault |
| `apps/recorder`         | Order books, trades and the index, written down as they happen                        | core, kalshi, feeds, live, db                   |
| `apps/gap-scan`         | Groups of contracts that pay more than they cost, watched and tried on paper          | core, kalshi, live, db                          |
| `apps/cli`              | The `ktrader` command. Knows only the web app's address                               | nothing                                         |
| `apps/stella`           | Stella's server: coding sessions, and the door to the engine of the in-app agent      | agent                                           |

The rows of `apps/engine`, `apps/stream`, `packages/contracts`, `packages/billing`,
`packages/vault` and `packages/platform-tests` are in `docs/platform.md`.
`packages/eslint-config` and `packages/typescript-config` hold the settings of the tools.
`apps/tape`, `apps/lake` and `apps/widget` are outside the pnpm workspace.

Lint enforces these tables from `packages/eslint-config/boundaries.js`, and a test there compares
it with every row of both. `EXCEPTIONS` in it lists the imports that still break them: the web app
may import the recorder only in the files named there.

`packages/core` is one package on purpose, although a change of it runs nearly every test again. The bot
loads all of it but the folders `capture`, `charts`, `factory`, `platform`, `variables` and `watch`, and its
other folders import each other in a circle. Those six as packages of their own would save next to nothing:
`packages/live` and `packages/db`, which the bot depends on, import five of them, and a commit that changes
one mostly changes the rest as well. The count is in
[issue 310](https://github.com/macanderson/ktrader/issues/310).

`packages/kalshi`, `packages/live` and `packages/db` have server-only modules.
`packages/kalshi` and `packages/db` close theirs to a browser in `package.json`, where their entry
under `exports` is `null` for the `browser` condition. A build that imports one in a client component
or a worker then fails. In `packages/kalshi` a test keeps that list complete
(`packages/kalshi/README.md`). In `packages/db` everything is closed but `@ktrader/db/bars`. An
`import type` is always fine, because nothing of it is left in the build. In `packages/live` it is a
rule to follow: a client component or a worker imports types from it, and nothing else.

The packages do not import `server-only`, because the bot and the recorder load them outside React,
where it throws. A file of `apps/web` that must stay on the server does import it, as
`lib/owner/deployment.ts` does. `apps/web/server/browser-imports.test.ts` builds a small app that
breaks these rules and expects Next.js to refuse it.

## Conventions

- **Units.** Price is an integer in 1/10,000 of a dollar (1¢ = 100). Quantity is
  an integer in 1/100 of a contract. Cash is an integer in millionths of a
  dollar. Price × quantity is therefore exact cash.
- **YES scale.** Every price is a YES price unless its name says otherwise.
  Buying NO at 40¢ is selling YES at 60¢.
- **Time.** Epoch milliseconds, always passed in. `packages/core` cannot read a clock.
- **No look-ahead.** A value used at time _t_ carries a timestamp at or before _t_.

## Live data

`@ktrader/live` produces `LiveEvent`s from one of two sources:

- **socket**: Kalshi's WebSocket, when `KALSHI_API_KEY_ID` and `KALSHI_PRIVATE_KEY` are set.
- **poll**: Kalshi's public endpoints every few seconds. Slower, but the app
  works with no key at all. The page says which one it is on.

`GET /api/stream` sends them as server-sent events. The route ends each
connection about ten seconds before the function limit with `bye`; the browser
reconnects and starts again from fresh snapshots. The server merges updates (at
most four quotes a second per market) so a phone is never flooded.

The `ts` of a quote says when it was last known to be right, not when it last
changed. A quote that stays the same is repeated with a newer `ts` whenever Kalshi
has sent anything newer. A browser gets such a repeat about once a second.

A browser gets the best 25 prices of each side of an order book. The book says in
`rest` what waits beyond them, so a missing price is never taken for an empty
market. The bot and the scheduled jobs listen to the hub in the same process and
get every price.

Trades come with two promises: since when none is missing (`completeFrom`) and,
when the server has to ask Kalshi for them, when it last got an answer (`readAt`).
The engine turns both into the desk's `flowState`. A page can then tell a window
in which nobody traded from one whose trades are not known.

**Variables.** `packages/core/src/variables` works out numbers about a market second by second, for
studies and for bots with the same code (its `README.md`). They hear every message through
`onMarketEvent` of `openHub`, before the hub thins it out, or the same from recorded rows. A nightly
workflow keeps what they are measured against in the document store. No strategy reads one yet, so no bot listens.

One worker in the browser owns the stream and connects to public exchanges
directly, so public data never passes through our server. It runs the engine and
posts a compact snapshot to the page. The page never computes a number. The Bot page
also has the worker follow the bot's rule on these prices (`useCall`), which is what
its live call shows.

**The index.** These contracts settle on a 60-second average of the CF Benchmarks
real-time index. If the key is entitled to it we use it (`official`). Otherwise we
use the median of several exchanges (`estimate`), and the page says so. Odds need a reading
that is at most two seconds old. So when the newest official one is older, because the
index says nothing or because its readings arrive late, the estimate stands in until a
young one is back (`live/coin-price.ts`). The page's worker makes an estimate all the
time, and the hub that the server and the bot read makes one once a second while it
is needed (`estimateIndex` in `packages/live/src/hub.ts`), so their odds can pause for up to
a second. The odds also rest on how much the coin moved in each
minute that has ended. A minute ends with the reading that is dated exactly on it, and
it is in the odds as soon as that reading arrives. `minuteTs` of a view says which
minute was the last one, and `waitForMinute` (`live/minute-wait.ts`) says how long a
decision on the minute waits for it: one second at most. Only a rule that asks for it
waits (`entry.waitsForMinute`). The
official index is never republished, and nobody but the account holder sees it without a source right (`docs/platform.md`). The web app does not store it. Only
the recorder does, in the owner's private storage and for the owner's own research, because a rule that is tested on
recorded order books needs the index of the same second.

**More coins.** The coins and their up-or-down series are data and nothing else: one
row for a coin and one for a series in `packages/kalshi/src/series-rows.ts` (nine
coins, each with a 15-minute series: Bitcoin, Ether, Solana, XRP, Dogecoin,
Hyperliquid, BNB, Zcash, and NEAR). A row has the source and the id of the price that
settles the coin's contracts, how many decimals a reading and a result have, and the
series whose events draw the index of the past: the coin's hourly price levels, or its
own 15-minute series where Kalshi lists no hourly contracts (Zcash and NEAR). Tickers, links, datasets, what
the app learns, the archive and the live side follow from the rows, so another coin
or a series of another length is a row and no code. A series' row also says whether
a rule was tested on that series' own history (`tested`, read through
`TESTED_SERIES`): those are the series to offer where a strategy is given a series
to trade. Every series is heard, kept, and learned from either way, and a bot trades
whatever series its owner's plan names. A program can give a paper bot a few more pairs
of a version and a series (`ON_PAPER` in `apps/web/server/capabilities/bot-sets.ts`),
and a bot with real money is refused them. A row says nothing about what a rule earns
on a coin.

**Kinds of contract.** The same file says for every series what it is about: its asset, the
class of that asset (crypto, currencies, stock indexes, commodities, interest rates), and
what its contracts ask and for how long. A new kind is one row there. `contract-kinds.ts` beside it turns
a market into those three facts, and `contract-choice.ts` is the one way to choose contracts by
them: in the address of a page, in `GET /api/bot/history` and in the capabilities. Within a
facet any of the chosen ids will do, and the facets narrow each other. A series without a row is
"Other" and keeps its ticker as its asset, so it counts in the whole and never as Bitcoin. The row
of a series whose asset is in `ASSETS` names contracts and does no more: nothing reads their prices.
So do the rows of the hourly levels of every coin but Bitcoin: no bot hears them.

A hub is about one series and its coin (`createHub({ of })`): the coin's
own index, its own contracts, and its own estimate from the exchanges' price of that
coin. Bitcoin's hub also carries Bitcoin's hourly contracts. Whoever builds an
engine for a hub takes the coin from the hub (`hub.of`), as the minute job does. A
reading of the index names its coin, and one that names none is Bitcoin's. An engine
drops the readings of every coin but its own. Each series learns from its own
results and keeps its own weights (`trust/<series>.json`). A series without two
weeks of results of its own has no weights. Its odds stay Kalshi's price, so a rule
that buys on an edge of those odds buys nothing there. Nothing is borrowed from
Bitcoin.

**Prices that are no coin.** A row of `COINS` can also be a currency, a stock index, a yield, a
metal or oil. It says its class (`class`), what the price counts (`unit`), whether one reading or an average
settles (`settlesOn`), what the exchanges call it or that they do not trade it
(`pair: null`), and when it is made (`tradingHours`). None of them is followed yet. One
that pages can only name is a row of `ASSETS` in the same file. A
row whose settling price nobody here reads stays a row (`isFollowed` in `coins.ts`).

Their price of this moment comes from `startUnderlyingRates` in `packages/live/src/underlying-rate.ts`, by
the second and for the owner alone. A thread of the bot starts it once a strategy of a package asks about such a
price (`docs/bot-private-package.md`). How old it is on a machine, without showing a
price: `pnpm --filter @ktrader/live rate EURUSD,GOLD 10 5`. The past of the same prices:
`docs/jobs.md`, "The underlying-values job".

- **A market that no row knows** is of the kind `other` and about no coin (`coinOf` in
  `pricing/volatility-coins.ts` gives null). It gets no odds and no order, and
  `modelProblem(null)` says why. A saved market of any other kind that names no coin is
  Bitcoin's: it is from before the coins, or from the market list, which leaves Bitcoin
  out.
- **Hours.** `packages/core/src/trading-hours.ts` knows the days of the week, the hours
  and the holidays of a price, in New York time. `"always"` is a price that is made
  around the clock. A closed night is no gap: the forecast of the swing goes on in the
  morning where it stopped. The jump over the night is no move of a minute, so the first
  minute of the morning is left out, also when it was measured: a source can repeat its
  old price past the open (`pricing/volatility.ts`). The windows of `tickers.ts`, the
  listing, the charts of the index, the past that is loaded, the history and nights jobs
  and the health states ask the same hours, so nothing is waited for, reported missing or
  called broken while a price is closed.
- **Kalshi's exchanges.** Which of them a bot has to be on comes from the market
  (`MarketSpec.shard`), never from its series or its coin.

**The bot's desk.** The bot follows several series through one desk
(`packages/live/src/live-desk.ts`): one hub and one engine for each series, behind
one stream that reads like a single hub's. The desk follows Bitcoin's 15-minute
series always, the series that the runs that are on name, and those where the bot
still holds something or an order waits (`apps/bot/src/follow.ts`). So a coin's hub
opens when a run trades it and closes when the run is over and nothing is left
there. All hubs share one allowance of requests at Kalshi. A plan of one rule trades
Bitcoin's series only, whatever else the desk follows. Bitcoin's hub brings the hourly
levels and the 15-minute window whose strike a ladder rule goes by, also when the plan
names the levels alone.

Bitcoin's estimate from the exchanges was checked against what its contracts
settled on, so Bitcoin is traded on it while the official index is away. No other
coin's estimate was checked (`estimateChecked` in the coin's row). Such a coin is
traded on its official index alone: its engine never hears the estimate, and while
the index has not come for five seconds the bot opens nothing on the coin's
contracts and cancels the bids that wait there. An underlying that only a package prices comes
once a minute through `Desk.hear`, and there it is 63 seconds. `desk.problem` says why in one
sentence. So nothing is bought on a price that nobody vouches for. What the bot
holds there it still sells, by the strategy's exit plan or after a stop, because the
contract's own price comes from Kalshi's order book. A rule that buys in turns sells
there only at its stop line ("The stop line" in `docs/strategies.md`). A turn that
passes meanwhile is counted as a turn without odds.

Which indexes a key gets is Kalshi's to say. Ten seconds after its start the bot asks
once (`askIndexList` in `packages/kalshi/src/index-list.ts`, Kalshi's documented action
`indexlist`), on a short line of its own. The answer is one line in the log and
`indexes` in the bot's status. The Bot page shows it under a plan with a coin that is
traded on its official index alone. It is news and nothing else: the bot goes by the
readings that arrive, and when Kalshi does not say, nothing changes.

**Which exchanges.** The app uses Kraken and Bitstamp. Research may use Coinbase too
(`research/fetch/coinbase.py`). Gemini, Crypto.com and Bullish are left out of both:
their terms rule out using their prices for an index, a fair value, a derived work or a
trading algorithm without consent.

**The recorder.** Kalshi does not publish past order books, so the recorder writes them down as they
happen, with the trades and the index of the same second. It only reads. It runs in one of two ways and
writes the same hourly files either way. On a server it is one process (`apps/recorder/README.md`, and `docs/recorder-on-aws.md` for AWS). On
Vercel a scheduled job starts a shift every five minutes, each shift records eleven minutes so that two
always overlap, and an hourly job joins their parts (`docs/recorder-on-vercel.md`). The server on AWS keeps
every hour in a private S3 bucket and the shifts keep theirs in the Blob store. A reader refuses the newest 28 days unless a reason is logged. The server on AWS
fetches a new version by itself when a merge changes the recorder, and starts it in a quiet minute.
`docs/recorded-data.md` lists every kind of data that ktrader stores, since when, where and at what cost.

## From price to verdict

1. `pricing/` turns the coin's price, the strike, the time left and recent
   volatility into odds. Kalshi's price is not an input. Every coin has numbers of its
   own for this, fitted on its own index (`pricing/volatility-coins.ts`). One engine
   follows one coin, and a coin without numbers gets no odds of our own: `modelProblem`
   there says so in a sentence, for the bot's log and for the page. A market of such a
   coin, and one that nobody here knows, waits for a reason of its own (`no_model`), which stands before every reason
   that passes, so it never looks like an old price.

   `fairValue` gives a 15-minute contract other tails than the hour, so the same strike at the same close
   can have two odds. `pricing/settlement-curve.ts` has one distribution for each closing time, and every
   contract that closes then is read from it: nothing can contradict there. A strategy version that wants
   it has to say so. `fairValue` stays as it is for the versions that were published with it.

2. `learning/trust.ts` starts from Kalshi's price and moves it part of the way towards
   those odds. How far is learned from results, anew every night and separately for five
   parts of a contract's life. Where past results do not support our odds, the price stays.

   **Numbers that are learned every night.** A rule can ask for odds from other numbers
   than the fixed ones: `entry.numbers: "nightly"`. The formulas are the same.
   `learnNights` (`pricing/nightly.ts`) learns the numbers of one day from the 77 days
   before it, and nothing later. Trust belongs to the odds that it was learned on, so
   these odds have a trust of their own for each series. The engine knows both kinds at
   the same time, and `view` gives each rule the odds that it asks for (`numbersOf`).
   Until a coin has a night, and its series a trust in the odds that it gives, the fixed
   ones stand in, and `nightTs` of the view is null. A ladder rule also names the tails
   of its odds (`tailsOf`). Such a view has our own odds alone and needs no trust. A new
   night reaches the bot some minutes after midnight UTC, and until then the one before
   holds. A past market carries both kinds of odds (`MarketBars.nightly`), and whoever
   tests a rule takes the right ones with `marketsWith`: there nothing stands in, so
   without a night such a rule buys nothing.

3. `decide.ts` subtracts the fee and the spread. The answer is `trade` only when
   the remaining edge is larger than its own uncertainty. Otherwise it is `wait`,
   with the reason.

"Wait" is the normal answer. The interface treats it as a result, not an error.

`plan.ts` answers the rest for every contract with odds, call or no call: how it is
likely to end, which side to buy, the most to pay and the price to sell at.

- **Side.** The one worth at least 1¢ more than it costs after the fee, or else the more
  likely one. The engine remembers the last side: a cheap one stays until its edge is under
  0.5¢, a likely one until its odds are down to 49%. So a pick does not flicker.
- **Buy-in price.** The highest price that still leaves the edge a call needs. For a call
  it is the verdict's `maxPrice`.
- **Exit price.** The lowest price that, after the fee, brings in more than the contract is
  worth. When no price does, holding to the result is better.
- **Not proven.** Where results do not support our odds, the blend is Kalshi's own price.
  The plan then uses ktrader's own odds and says so. Its buy-in price must also be good by
  Kalshi's odds, so it is always below the price on offer. It is never a call. Where results
  speak against our odds (a weight below 0), the plan names no price at all.
- **Basis.** ktrader's odds, Kalshi's odds, the weight past results give to ktrader and the
  margin of error, two standard errors. `confidence` sums them up. The margin holds the doubt
  about that weight only: how often such odds came true is in the Journal's calibration.

A plan is for reading. The rules, the backtests and the bot do not use it.

## Rules, backtests and the bot

A `Rule` is plain data: when to enter, how to order, when to get out, how much.
`stepRule(rule, state, view)` turns it into `Intent`s. The backtester, the paper
account, the demo account and the real account all call that one function. A rule for the
market `ladder` trades an hour of price levels as one market: `bestStrike` picks the level
that a look is about, and `stepRule` goes on with it (`docs/strategies.md`, "Hourly levels
above 98¢").

**Backtests** run in a browser worker on datasets the deployment builds itself
from Kalshi's public API and keeps in private storage. They go back as far as each series
does, one more day at a time ("The days from before a dataset began" in `docs/jobs.md`). Two protections against
fooling ourselves:

- The newest weeks are locked. A rule can be run on them once, after its owner commits to it.
- Every run is counted. The more rules have been tried, the stronger a result has to be.

A run counts as a try as soon as any of its result was shown. The page shows no
number before the end, so a run that was stopped or that failed is no try. The server
cannot see what the page showed. So it writes every run down before it hands out data,
and takes a run out of the count only when the page reports that it ended without a
result. When that report gets lost, the run counts, and the page says so. A look at the
locked weeks is different: it is used up when its run starts, because by then the
locked days can be loaded.

**On the server.** The agent, MCP and the command line have no browser. For them `backtest_run`
(`apps/web/server/capabilities/backtests.ts`) replays a rule on the server, with the code, the
inputs and the record of the page. `backtests-worker.test.ts` beside it runs one rule both ways
and compares the results, so an input that is added to the page has to be added there too.

- **The days.** The answer names the first and the last day that were tested, and every day of
  the period that had no data. A request that reaches into the locked weeks is refused before it
  counts. `backtest_look` reads those, once for each rule. Days that are sealed for agents are left
  out and named, and a look that would reach one is refused ("The sealed weeks" in `docs/jobs.md`).
- **The tries.** There is no limit on the runs. The answer says how many came before, what
  that many ask of a result, and what a first run would have had to make.
- **A run that takes long.** With `asJob` the answer comes at once, with the id of the run, and the
  work goes on in the same function until its time limit (`maxDuration` of the route).
  `backtest_result` has the answer, for a run that was waited for as well: reading it again is no
  new try. The answers are in `backtest/<userId>/answers/<run>.json` (`backtest-answers.ts`).
  The command line waits as long as the function may run (`apps/cli/src/send.ts`). An MCP client
  waits as long as it was set to, so over MCP a long run is a job.
- **A long test from the page.** "Run on the server" is the same job, asked for by a person:
  `POST /api/backtest/jobs` starts it and `GET /api/backtest/jobs/<run>` has its result
  (`backtest-jobs.ts`). It has routes of its own because a capability runs as an agent, for whom
  sealed days are left out. The whole result lies as `page` in the answer of the run, and only the
  page gets that part. It holds no looks at order books: they are read again each time, so those of
  a deleted run do not come back. A run with `onServer` in the record can be opened under "Rules
  tried", one of an agent too. A look at the locked weeks is no job.
- **The checks.** They come after the result and take as long again or longer. The result is in the
  record, and the answer without the checks is kept, before they begin (`runTicket` waits for
  that). A run that is cut off during them loses only them.
- **When a write fails.** From the moment a run is counted, no failed write ends it, because a look at
  the locked weeks cannot be repeated. The answer then says `isSaved: false`, or `backtest_result`
  gives the part of the result that the record of runs has.

**How orders fill.** The replay (`packages/core/src/sim/replay.ts`) goes through a market bar
by bar. The rule decides at the end of a bar and knows nothing newer. An order that trades at
once meets the last price that the bars show by the moment it is priced, and that is at least
a second after the decision. It fills there if the price is within its limit. Otherwise it
trades nothing, and the rule hears of that at its next look. Nothing that comes after that
moment plays a part. If a fill went by where the bar ends, an order would buy in the bars that
end lower and miss the ones that end higher, and a market where every price is fair would look
like a losing one. So on bars of a minute an order meets the price that the rule saw, sent by
the bot or by hand. On bars of a second it meets the price of the bar that has ended by then,
and it can miss. Bars show that a price moved, not when, so this is the kind end. The hard end
is a setting of the replay, and the checks below run it.

**Scheduled news.** A rule with `skipNews` stays out in a test when the bot did. The news job
writes down what the bots' calendar said of each day (`packages/live/src/news-days.ts`), the
history job copies the events of a day to that day (`events` in the manifest), and `wasQuiet`
in `packages/core/src/live/calendar.ts` counts an event only from the moment on at which it
was known. The Backtest page and its checks, `backtest_run` and the scores job go by that. A
day from before this was written down has no `events`. That means that nobody knows, not that
nothing was due: the rule trades all day, and the result names the filter in `ignored`.

**A turn that bids first.** Its bid waits for a few seconds, at the best bid or one price step
below the offer (`order.bidAt`), and what the bid did not buy is bought at once. The replay
asks the rule again at the moment the bid is over, inside a bar too, as the bot does. The bid
fills at its price when a trade went through it in a bar that ended while the bid waited and
that the bid was there for most of. What comes later may not decide whether the rest is bought.
So on bars of a minute no bid of a few seconds fills. Such a rule then makes what the same rule
makes without the bid, and what a filled bid saves is not in the result. `bids` in the result
counts the bids, those that filled, and those that no bar could show. To see what bidding first
is worth, test it on bars of a second.

**In dollars.** The page asks for a sum to start with, the size of a trade and the largest
order in contracts. The defaults (`DEFAULT_ACCOUNT` in `packages/core/src/account.ts`) are
$100, half of the Kelly stake, no smallest trade and no largest order. The engine trades all
markets of the test on that one account (`packages/core/src/sim/account.ts`), in the order of
time and with the bot's own sizing (`moneySizer`):

- **The account grows and shrinks.** Every stake is a share of what the account is worth at
  that moment: its cash and what is open, at what it cost. A result is back in it before
  the next order is sized.
- **Sizes are hundredths of a contract,** rounded down. The first order on a side of a market
  buys one hundredth at least, where the settings and the cash allow it.
- **The stake follows the measured edge,** unless the settings say no. The run keeps the
  tally that the bot keeps (`edge-track.ts`): what its settled trades made against what the
  rule expected of them. The tally is read at the full hour, and the stake is cut by it before
  it is rounded.
- **Cash.** An order costs no more than the cash at hand, with its fee and at its own
  limit. What the cash does not cover is cut off. Every day pays by the same schedule of fees,
  `STANDARD_FEES` unless the run gets another one (`BacktestInput.fees`).
- **The smallest trade.** An order that the largest order or the cash left below it is not
  sent. One that only the book made that small is.
- **What could really be bought.** Saved days have no sizes. So each moment at which a rule
  wants to buy shows one of the looks at an order book that a bot had at its own signals
  (`offers`, measured by `packages/live/src/book-offers.ts`). The order buys no more than that
  look offered at the best price, also where a part of it sets off what is held. Strategies
  that share an account share the look: each finds what the ones before it leave. What they
  bought is gone for as long as the book shows its price, as at the bot's paper exchange: a later
  turn at the same price finds only what is left, also when a better price was there in between.
  Once the best price was a worse one, it is a new book. A strategy that bids first is held to
  the look of its turn, less what others took of it since. A larger account finds no more in it.
  An order that waits for somebody takes nothing from a book and keeps its size. For a series with too few looks nothing is cut either. The result counts
  those of these orders that were larger than `usualOffer`.

`apps/bot/src/parity-money.test.ts` holds these orders to the bot's, to the hundredth, and
`parity-book.test.ts` does it where a book offers too little. The result counts what came
between the rule and its money, and the page says each count that is not zero (`limitsWords`):
`capped` by the largest order, `trimmed` by the cash, `cutToBook`, `beyondOffer`, `skipped` for
lack of cash or below the smallest trade, `unstaked` because the settings gave no stake, and
`missed` because the price had gone.

What one contract made stands below the money, because it does not depend on it and so rules
can be compared by it.

- **The range of the test.** The days of the test are drawn again in another order, and each
  is traded again by the account that meets it (`AccountRange`). The test writes down what its
  rules asked for, also what it did not buy (`packages/core/src/sim/day-book.ts`). The day then
  goes through its orders one after the other: the stake of this account, less what it holds
  there itself, within what the look has left, the largest order and its cash
  (`packages/core/src/sim/day-again.ts`, which says what it cannot know). Growing each order by
  itself does not do: a rule in turns then bets its stake once a turn.
- **A projection says what it rests on.** The 90-day replays of the K scores
  (`packages/core/src/sim/k-scores.ts`) look ahead, so they carry their source with them
  (`KScores.basis`): the days, the trades, what a contract made with its margin, whether
  those are the locked weeks, and how many looks at order books stand behind the sizes. Locked
  weeks prove that the rule was final before it was tested on them. They do not prove that
  nobody knew them: other rules had their look, and the nightly tests replay them. The replays
  trade as often as in the last four weeks of the test where that is rarer. The same draws are played with half the edge and with none (`KScores.weaker`),
  where a contract makes half of what it made, or loses its fee.
- **The range comes first in the words.** `projectionWords`
  (`apps/web/components/strategy-results/projection-words.ts`) says a projection: from the low
  end with no edge to the high end with all of it at the count of trades that it takes, then the three middles, then the source. The
  agent gets it as `inWords` of the K scores (`plainMoney`), and `KScoresView` shows it on the Backtest
  and Strategies pages with its `mark`: a few words of the source that are always in view. What a test
  itself ended with is one order of days, so no page leads with it where there is a range, and the list of runs has the range
  below it. Whether a projection came true stands on the Bot page, month by month
  (`packages/core/src/strategy/projected-months.ts`).
- **Other money is no new try.** It changes no trade of the rule. The page replays the last
  run's days with the new sum in a new worker, and the server hears nothing of it. A look
  at the locked weeks cannot be replayed: its days are handed out once.
- **A run keeps its money in short.** The record of runs holds what the account started
  with, what it ended with and over how many days, and its projection with its source.
- **A strategy by its name.** The rule of a run is matched with the catalog by `bodyHash`,
  so the results say "Learned odds, version 2" and not only the rule's settings.
  `/backtest?rule=version:<id>` and `/backtest?rule=saved:<id>` open the page with a rule.
- **Practice.** `/backtest?practice` runs the whole page on made-up contracts in the
  browser, without storage and without a server's record.

**How far to trust the judge.** `packages/core/src/factory/` tests whoever judges rules, and the data
they are judged on. `planted-days.ts` copies saved days so that a rule is worth nothing in them, or earns an
edge of a known size. `planted-batch.ts` hides both among real candidates and reads the judge's words: a
fake that passes, or a plant that is missed too often, puts the results since the last good check in doubt.
When more fakes pass than luck explains, or the canary finds the lab early, that judge's first reading is off for
good and the admissions of its last batches go back into doubt (`bookOf`). `readings-due.ts` lists who has to be
read next, and on which days not. `judge list` prints it. The ledger and the loop around the judge: `docs/factory.md`.

**How far to trust a result.** `runChecks` (`packages/core/src/sim/robust.ts`) asks what the
numbers of a run do not say by themselves. It replays the same rule on the same markets, so
it is no new try.

- **Luck.** Every entry, held to its market's result, is settled again as a fair bet at the
  price it paid, a thousand times. Such a run loses its fees on average and nothing else.
  The check says how many of those runs the same entries beat at the real results. A trade
  that got out or sold early is read as held too, with every fee it paid (`heldToResult`): a stop leaves mostly
  winners to be held and a target mostly losers, so what is left is no fair bet. So the
  check does not test the exits. For a rule with such trades it does not hold while the
  rule made no money, and stays open where it made money with entries that did not beat
  luck. Trades of the same close share one draw. Results are never swapped between markets: a 5¢ contract would
  then win half the time, and any rule that buys the cheap side would win. How many runs
  a result has to beat depends on the tries on the same data (`luckBar`): the one chance
  in twenty of being wrong is shared out over all of them, as it is for the bar of the
  result itself (`errorsForTries`). A higher bar takes more runs to show, so their number
  grows with the tries, up to 20,000 (`luckRuns`). The verdict of the result asks for more
  than this check: it goes by how much the days differ, and each half of the days has to
  clear a bar of its own. Where the check holds and the verdict is still "could be luck",
  the page says why. The page names one bar for the whole time, the higher of the two that
  the tries set (`triesBar`): the shared-out one in twenty, and what the luckiest of that
  many worthless rules shows (`neededT`), which is what the verdict asks for.
- **Old signals.** The rule runs again on markets that keep their prices and their results
  and read what was known a day earlier: the coin's moves, the large orders, the window
  before, and how far our own odds stood from the price. The rule keeps the trust in our
  odds that it earned on the real markets, so it trades about as often. A signal that says
  nothing about a market has to lose what a trade costs. If the rule still makes money, the
  money does not come from its signal. A rule that reads only Kalshi's prices has no such
  check.
- **Over time.** Each New York month on its own, the share of months that made money, the
  worst one, and the later half of the days against the earlier half. Then what a contract
  made over the 30 days up to each day, and whether the newest 30 days made less than the
  days before them by more than chance allows. A day counts as one observation here too.
  The page draws what a contract made up to each day as a line (`edgeOverTime`). A day has
  a point there only when all of its 30 days lie in the data and five of them have a trade:
  with fewer, one lucky day would be the best that the rule ever was.
- **Fills.** The same run with every order a second later (`laterFills`), and the same
  trades with every fill a cent worse. Bars have one price each, and they show that a price
  moved, not when. Inside a bar the replay lets no order miss for its price, so an order at
  the price it saw looks better there than at the exchange. The later run takes the other
  end, the replay's hard case (`gone: "by the next bar"`): an order to get in that allows
  no more than the price it saw buys nothing where the next price of the bars is beyond it,
  or where nobody is left on that side (`priceIsGone` in `sim/gone.ts`). The replay alone
  decides which order trades. Such an order goes out and misses, as the bot's order does,
  and the rule looks again later. The checks keep books of these orders by their names and
  say what they would have made at the price they saw. The truth lies between the result
  as it is and this run. An order with room for the move fills at the price the bars show.
  What is left is measured by the whole profit, because fewer orders fill. A cent worse is
  worked out on the trades, because the rule decided on the price it saw.

`runBacktest` keeps only its newest 200 trades. The checks need all of them and take them
from `replayRun`, the replay that `runBacktest` itself sums up. Only the run on old signals
has a replay of its own (`replayOn`), because it keeps the trust that the real markets
earned, and a test holds the two together. With one run on signals a day old the checks
take about three times as long as the backtest. The runs on luck cost little next to that
until the tries on the data are many.

The Backtest page shows them below the money, under "Can it be trusted?", each as one
question with its answer: holds, fails or open. The numbers are per contract, or of the
rule at its own size, because they are about the rule and not about the money: a result
that is counted again with other money keeps them. A weak result of the later run is open,
not failed, where orders found their price gone. The worker posts the result first and
then goes on to the checks, which arrive as a message of their own (`checks`), so no
number of the result waits for them. The page keeps that worker until they are there and
takes them only from the worker of the last result. When they cannot be worked out, the
page says so and the result stands. The sentences are in
`apps/web/lib/backtest/checks.ts`.

A run over years never has all of its markets in memory. The page, `backtest_run` and every
other caller of `runTicket` hold the days packed and compressed (`lib/backtest/held-days.ts`)
and unpack one after another for `startBacktest`, then once more for `startChecks`. Those two
are the engine: `runBacktest` and `runChecks` give them all markets as one day. What a run has
to know of every market before the first one trades, such as its first open and its longest
bar, is taken from each day as it arrives (`factsOf`). A day of hourly levels takes about 2 MB
as markets and a tenth of that compressed. `sim/day-by-day.test.ts` holds the two ways together
to the last unit, and `held-days.test.ts` shows that a day is let go once it is traded. Code in
the engine that keeps a market, or a view of its columns, undoes this: copy the numbers.

`runBacktest` takes no period and reports no progress, on purpose:

- **No period.** The server decides which days a run may load, and the run gets the
  markets of those days. A second period in the engine could disagree with the one that
  was written down.
- **No progress.** The replay is short next to loading the days, and that part does show
  its progress. The page can stop a run at any moment by ending its worker. A count of
  finished markets would tell its owner nothing about the rule, and anything more would
  be a result.

**The bot** is a separate process that runs the bots of its owner's list: any number on
paper, ten to a thread, and each one with real money in a thread of its own. The capital
is shared among the bots in the same account at Kalshi, each with a part of it and one contract
type (`docs/bot.md`, "Many bots"). For each bot, the web app writes a `BotControl` document; the bot
reads it every few seconds and writes `BotStatus`.

| Layer       | What it does                                                                                        |
| ----------- | --------------------------------------------------------------------------------------------------- |
| Default     | Off. A missing or unreadable control document means off                                             |
| Start       | The owner's, on the Bot page, for each bot. It lasts until the owner stops the bot                  |
| Strategy    | The one the owner assigned on the Strategies page                                                   |
| Limits      | The owner's, on the Bot page. Each can be switched off. The code and the environment hold no others |
| Every order | Checked against those limits before it is sent                                                      |
| Expiry      | Every waiting order expires about 10 seconds ahead and is renewed every 5 while the bot is healthy  |
| Stop        | Trips the run's order group: it cancels everything and refuses new orders. Then clears `enabled`    |
| Doubt       | An order whose answer got lost freezes its market until its fate is proven                          |

**If the bot itself is gone**, a stop from the page has nobody to carry it out, and
Kalshi has no automatic cancel on disconnect. So nothing may depend on the bot
being alive: waiting orders expire within seconds, every order carries
`cancel_order_on_pause`, the order group caps how much can fill in 15 seconds, and
what is held goes to its result. When the bot's status is stale the page says so, and
real money cannot be started.

**A lost answer** is the dangerous moment: the order may exist or not, and sending it
again can create a second one. Kalshi does not promise to refuse a repeated client id.

- An order is saved, on the disk or in the Blob store, then sent once. A retry is a new decision with a new id.
- Every order that opens a position can expire: 10 seconds for a waiting order, 3 for
  one meant to trade at once. That rules out Kalshi's `immediate_or_cancel` for
  entries, because it cannot carry an expiry.
- Seeing the order in Kalshi's list or stream settles its fate. Not seeing it counts only
  after a wait: 10 seconds past its expiry if the stream never dropped, 30 if it did. Then
  two fresh lists, the market's fills and the position must all show nothing.
- Until then the full size counts as open and nothing else is sent for that market.
- Kalshi calls the age of its lists approximate, so this is strong evidence, not proof. The
  lost id is kept. If that order ever turns up, the bot stops and calls the owner.

**Closing after a stop** happens outside the order group, because a tripped group
refuses every new order. Only orders that can only reduce a position are allowed then.

**The money at Kalshi.** An order sent through the API can only use what is already on the
exchange shard of its market. A numbered subaccount, picked on the Bot page, can keep the
bot's money apart from the rest.

**Where it runs.** Only one copy may trade. The bot holds a lease in its own state document, taken by
compare-and-swap, and a copy that loses the lease closes its gateway. A process that the service starts in
the place of a dead one does not wait for that lease. That lets it run in two ways. As
one always-on process, on a small server in AWS Ohio, where Kalshi's own addresses are: that is how it is
meant to run (`docs/bot-on-aws.md`), and an update starts the new version next to the old one. CI publishes each version that passed, the
server fetches it by itself, and the bots move to it when the owner clicks on the Bot page. Or as shifts
(`BOT_SHIFT_MINUTES`), each handing over to the next, in a Vercel project of its own and never inside the
web app. `docs/bot.md` has the settings, the documents and the commands.

## Strategies and their results

The strategies and their versions are a list in the code
(`packages/core/src/strategy/catalog.ts`). A version that does not pass the bar of
`proven.ts` is marked `retired`: it stays in the list, because runs, orders and bots name it, and it is
still tested each night, but it is no longer listed or offered. A result belongs to the rule that made it, whatever the size
(`bodyHash`), so backtests and runs of any size count for the same version.

`advanceStrategies` in `packages/live/src/strategies.ts` follows the versions on Kalshi's
real prices with the other jobs. Each finished event is replayed with the backtester's own
code (`playEvent`), one contract a trade, whether or not a bot trades it. All of it can be
worked out again from Kalshi's past prices, so losing the document costs a few minutes and
nothing else. A version that is new in the list gets the last 45 days too.

The saved prices are one a minute. A version that they cannot answer (`savedDaysProblem`
in `packages/core/src/sim/backtest.ts`) is not followed: the replay would trade it on
another signal than the bot's. The page then says why it has no test. `isVersionFollowed` in
`packages/live/src/strategies.ts` answers for the job and the pages whether a version is followed on a series,
and `neverFollowedProblem` beside it why one is followed nowhere.

All price levels of an hour settle on one number, so an hour counts as one result however
many levels a rule traded. The hour that ends at 5 PM in New York is left out, because its
levels trade for a day or a week.

One price a minute cannot say where a waiting order stood in the queue. The replay counts it
as last in line: it fills only when a trade goes through its price. It also looks once a
minute, where the bot would bid again within seconds. So the results of a strategy whose
orders wait have fewer fills than the bot would get, and the page says so.

A version for up-or-down contracts is followed on the series of every coin, each by
itself, and the results of each series are a document of their own.

`readStrategies` in `apps/web/app/strategies/load.ts` puts these results next to the
backtests and to what the bots made. All bots with real money count together there, and so do
all on paper. A bot's trades on a series are held against the
test on the same series (`liveByPart` in `packages/core/src/strategy/compare.ts`), never
against another one's. A backtest counts for the coin whose prices it ran with. The
Strategies page shows all of it and assigns a version to a bot, and `docs/bot.md` says what
a bot then does. The pages about what the bots trade read the same results through
`app/trading` ("Screens and their frames" below).

## The agent

`docs/agent.md` describes it, with MCP, the command line, cloud sessions, and the one guard of agents.

## Records and learning

Every minute a scheduled job writes a `Prediction` for each contract being
followed, before the result is known. When a contract settles it writes the
`Outcome` and a `TierResult` for each order size. Predictions are never edited.

- **Private document store**, which these docs also call the Blob store. It is an S3 bucket
  (`DOCUMENTS_BUCKET`): what was learned, the strategies' results and the last hours of
  the journal. Checked every minute.
- **Private Blob store, `journal-archive/`**: every prediction since the archive began, one
  file an hour.
- **Private Blob store, `underlyings/`**: the prices that Kalshi settles its currency, index,
  yield, metal and oil contracts on. For studies, and for the one process of the bot that makes the
  memory of a package's model. No page reads them (`docs/jobs.md`, "The underlying-values job").
- **Private Blob store, `memories/`**: what the models of private packages remember, one file for each
  version of a model (`docs/bot-private-package.md`, "The memory of a model").
- **Our own Postgres** (`terraform/live/data`): the predictions that pages read, all results and
  everything personal. The journal is written in batches every 15 minutes.
  Old days of the predictions, size classes and big orders can move to `journal-packed/` in
  the Blob store: `packages/db/src/journal-packed.ts`.

`advanceTrust` in `packages/live/src/trust.ts` learns from finished contracts, for each
series on its own. It needs no journal: like the strategies' results, everything it knows
can be worked out again from Kalshi's past prices. A backtest learns the same way as it
goes along, so on every day it knows only what was known then. The minute job calls it, and
the bot's server when that job has not for hours ("Learning in place of the web app" in
`docs/bot.md`).

`runScoreStrategies` (`packages/live/src/jobs/score-strategies.ts`) runs the Backtest
page's test for every catalog strategy on every saved dataset, and the Strategies page
reads what it wrote (`docs/jobs.md`).

A new store starts learning 45 days back, so it knows less than a rule that was tested on
months of prices. `trust/earlier/<series>.json` closes that gap: it holds what the days
before had taught, worked out by a study, and `advanceTrust` adds it once.

**From the index to a trade by the odds of a package.** The bot's process loads the packages of
contract types in a process of their own, and the threads that trade ask it over a channel
without waiting: `docs/bot.md`, "Strategies that go by a package".

**From the index to a trade by the nightly numbers.** The nights job reads each coin's
index and keeps the nights (`docs/jobs.md`, "The nights job"). The odds that they give
have a trust of their own, `trust/nightly/<series>.json`. The history job begins it from
the saved days, once those carry such odds, and learning goes on from there. The days before
them come in backwards, day by day, from Kalshi's archive ("The days before learning began"
in `docs/jobs.md`), so the trust grows for some days after it has begun.
`trust/nightly/earlier/<series>.json` keeps what they taught. Bot and server read nights and
trust through `createNightlyReader` (`packages/live/src/nightly-numbers.ts`): first the small
`jobs/nights.json`, and the nights themselves only when there is a new one. Every signal
line names the night behind its odds (`nightTs`) and how far their trust had learned (`through`). Without a night, or without a trust in
its odds where the rule needs one, the fixed numbers would stand in, on which no such rule
was tested. So the bot takes the odds away (`apps/bot/src/nights.ts`), and the rule buys
nothing until they are there. With a night that is old the bot trades on.

The app runs without either store: predictions are then kept in memory and the
page says they are not being saved.

The Reports page is apart from all of this: it reads the account's own lists at Kalshi each
time and keeps nothing (`docs/reports.md`).

## The owner lock

The app is locked with one secret, `OWNER_ACCESS_KEY`, which signs in the owner. Whoever the owner adds signs in with a link that
comes by mail, and has a session of another kind and a tenant of their own: "Signing in by mail" below and `docs/tenants.md`.
There is no open sign-up.

**When it is locked.** `lockOf` in `apps/web/lib/owner/lock.ts` decides. The app
is shut unless something says otherwise, and it does not have to recognise its
host to stay shut:

| `OWNER_ACCESS_KEY`       | Where and how it runs                               | State                          |
| ------------------------ | --------------------------------------------------- | ------------------------------ |
| 32 characters or more    | anywhere                                            | Locked. The key signs in       |
| Set, but shorter than 32 | anywhere                                            | Locked, and nobody can sign in |
| Not set                  | any sign of Vercel                                  | Locked, and nobody can sign in |
| Not set                  | a production build (`next build`, `next start`)     | Locked, and nobody can sign in |
| Not set                  | a production build with `OWNER_LOCK=off`, no Vercel | Open                           |
| Not set                  | not a production build (`next dev`, unit tests)     | Open                           |

A sign of Vercel is any of `VERCEL`, `VERCEL_ENV`, `VERCEL_URL`, `VERCEL_REGION`
and `VERCEL_DEPLOYMENT_ID`. `OWNER_LOCK=off` is for a production build on your
own machine and for the browser tests' server. It is ignored with any sign of
Vercel, it never overrides a key, and no other value of it does anything. So
`pnpm dev` is open, and a production build on your own machine needs a key or
`OWNER_LOCK=off`. A Vercel variable in a local env file (`vercel env pull` may
write `VERCEL` or `VERCEL_ENV`) shuts `pnpm dev` until a key is set or the lines
are removed.

In the state where nobody can sign in, every page shows one notice that names
the setting and says what to do: on Vercel, add it and deploy again; elsewhere,
set it in the server's environment and restart. Every address under `/api`
answers `401` with the same words. How and where the app runs is read once when
the server starts. The key is read for every request and is never kept, logged
or sent to the browser.

**The session.** The sign-in page posts the key to `POST /api/session`. The key
is compared in constant time: both sides are hashed, then `timingSafeEqual`. A
wrong key gets `401` after half a second, with one answer for every wrong key.
The right key gets a cookie: `HttpOnly`, `Secure` (left out only on plain http
on `localhost`), `SameSite=Lax`, `Path=/`, 30 days. Its value is
`v1.<expiry in ms>.<HMAC-SHA256 of "v1.<expiry>">`. The signing key is itself an
HMAC of a fixed label under the access key, so a new access key signs everybody
out. `POST /api/session/sign-out` ends the
cookie. `POST /api/session/everywhere` ends every session of whoever asks: `user_access.sessions_from_ts` says from when on
a session counts, and what began before is over. One session cannot be ended alone from elsewhere.
A member's session names them: `v2.<tenant>.<user>.<expiry>.<signature>`, signed under another label of the same key
(`makeMemberSession`). Each request looks up whether that member still has an account and when their sessions began
(`memberOfSession`), so somebody who is switched off is out at once. The owner's is looked up as well, and counts all the same when the
database does not answer: the owner is never locked out (`apps/web/server/owner-sessions.ts`).
A cookie with a good signature whose session is over gets to the sign-in page by `/sign-in?ended=1`.
`GET /api/session` says whether the session still stands. The pure
parts are in `apps/web/lib/owner/session.ts` and take the time as an argument.

**Two lines of defence.**

1. `apps/web/proxy.ts` runs before every request except Next's own built files.
   `decide` in `apps/web/lib/owner/gate.ts` is the whole rule, as a pure
   function. Everything needs a session unless it is on a short list, so a new
   page or route is locked without anybody thinking of it. A page is sent to
   `/sign-in?next=<path>`, and `next` can only ever be a page of this site.
   An address under `/api` gets `401` with a JSON reason.
2. `apps/web/app/owner.ts` is asked again close to the data, and there the request also names the
   feature that the account has to include. A mistake in the proxy's list therefore does not open
   the data.

**The two doors.** A new route or page goes through one of them:

- A route under `/api` is made with `route` from `apps/web/server/http.ts`. It checks the person,
  the sender of a change, the feature, the size, the shape and how often, before the route's own
  code runs. A route that changes something says `changes: true`. The scheduled jobs are made with
  `cronJob`, and signing in and out with `openRoute`.
- A page reads through `pageReading` (`apps/web/server/pages/ask.ts`) and never reaches storage
  itself, because a frontend has none (`docs/web-on-aws.md`). The reading in
  `server/pages/readings.ts` begins with `requireViewerPage(feature)`: a stranger is sent to the
  sign-in page, and for an account without the feature it returns null, so the page says so.

```ts
// app/api/<name>/route.ts
export const GET = route({ feature: "live" }, async ({ viewer }) => ({
  ok: true,
  value: await readSomething(viewer),
}))

// server/pages/readings.ts. The page: await connection(), then pageReading("news", null).
news: reading(isNothing, async () => {
  const viewer = await requireViewerPage("live")
  return viewer && readNews(storageOf(viewer).store)
}),
```

`apps/web/app/api/owner-check.test.ts` fails for a route that is made in another way, and for a
file that reaches storage without asking. Some older readers of pages ask only who is signed in
(`requireUserPage`): that test lists them with the place that asks for the feature, and a new one
does not join them. `app/api/tenants.test.ts` beside it asks each route as two other people.

**What needs no session:** the sign-in page and the page behind a link, `/api/session`,
`/api/session/sign-out` and the three of "Signing in by mail", Next's built files, the files listed in
`apps/web/lib/public-files.ts` (icons, manifest, start screens, link preview,
offline page and service worker), and `/api/cron/*`. The jobs keep their own check: they are called with
`CRON_SECRET` and without a cookie. `/api/recorder/health` and
`/api/jobs/health` need the owner's session or `CRON_SECRET` (`monitors: true`), so that a monitor can ask. `/api/mcp` and `/api/capabilities` take a session or
`AGENT_ACCESS_TOKEN` (`docs/agent.md`), and `/api/mcp` also `KTRADER_MCP_TOKEN`, which opens nothing else. `/api/bots/summary` takes a session or
`KTRADER_WIDGET_TOKEN`, which opens nothing else (`apps/widget/README.md`). The sample gallery under `/kit` does
not exist on the production site: it answers `404` there, with a session too.
Everywhere else it needs a session like any page. It shows made-up data, but it
sits in the app's frame, which opens the live stream.

**Commands.** A request that changes something is refused when a browser says
it comes from another site (`senderOf` in `apps/web/lib/owner/sender.ts`). A
request with neither `Sec-Fetch-Site` nor `Origin`, as a terminal sends it, is
only taken with the owner's session, or where there is no lock.

**In the browser.** When a request or the live stream is refused because the
session has ended, the page goes to the sign-in page, which leads back
afterwards (`apps/web/lib/owner/leave.ts`). When there is a lock, the account
menu has "Sign out". Without JavaScript the menu cannot open, so a plain "Sign
out" button stands in its place.

## Signing in by mail

Somebody types their address, gets a mail and presses the link in it. `apps/web/server/users/sign-in.ts` has the three steps, each an
open route, `packages/db/src/sign-in-links.ts` the rows, and `apps/web/app/sign-in` the pages.

| Step                      | What is sent | What it does                                                                                             |
| ------------------------- | ------------ | -------------------------------------------------------------------------------------------------------- |
| `POST /api/session/email` | An address   | Sends a link when it is that of a user. Gives this browser a random name in the cookie `ktrader-sign-in` |
| `POST /api/session/link`  | The secret   | In the browser that asked: signs in. In any other: answers with a code of six digits                     |
| `POST /api/session/code`  | The code     | In the browser that asked: signs in                                                                      |

- **Nobody learns who has an account.** The first step answers before anybody has looked, with the same words, cookies and limits for
  every address.
- **A link** is 32 random bytes, works once and for 15 minutes, and is kept as a hash. It stands behind `#`, which a browser sends to
  nobody. Opening the page uses nothing up, because mail programs open links to check them: only the button does.
- **Another device** gets a code and no session. So a link that somebody asked for and had another person press gives them nothing. A code
  works for 10 minutes, five tries and only in the browser that asked.
- **Limits** within 15 minutes: five mails to one address, and twenty tries of each step from one network address.
- **Not in the log:** an address, a link, a code or the text of a mail. An error of the database or of SES is named by its kind.
- **The owner** signs in by mail too once an address is saved in Settings, "Users", "Your email address". It is no environment variable and no
  capability. Changing it calls off the links that went to the one before. The access key goes on working beside it, also without mail and without a
  database. While nobody can say whether a member's session stands, the sign-in page shows its form, so the owner gets in from that browser too.

**The users.** The page Settings, "Users" adds people, sends an invitation again, corrects a name and switches somebody off or on
(`server/users/service.ts`, `/api/users`). It is the super user's alone. A new user has an empty tenant and nothing else. The invitation holds no
secret: it leads to the sign-in page. Switching somebody off ends their sessions and links at once and deletes nothing. While bots of theirs trade, or
when that cannot be read, it is refused until the owner has said whether they stop. The agent can do the same: `docs/agent.md`, "The users".

**Mail** goes out with Amazon SES in the region `AWS_REGION`, signed in by the role of the server (`server/mail/send.ts`), so there is no key. It needs:

1. `terraform/live/backend/mail.tf` applied: the domain at SES, its DNS records, and the right to send.
2. SES out of its sandbox, or each address that is to get mail proven there. `terraform/live/backend/README.md`, "Mail".
3. `MAIL_FROM`, such as `ktrader <hello@ktrader.app>`, and `SITE_URL`, the address that people open, such as `https://ktrader.app`.

Without `MAIL_FROM` or `SITE_URL` the sign-in page says that mail does not work and shows the field for the access key, and the page with the users says
that nobody can be invited. Links in mails begin with `SITE_URL` and never with what a request names.

**To switch the access key off** as a way in later: first save the owner's address and sign in with it once, on every device that matters. Then
take `createSignIn` out of `app/api/session/route.ts` and `KeyForm` out of `app/sign-in`. Keep `OWNER_ACCESS_KEY` itself: it signs all sessions. From then on
nobody gets in while SES or the database is down.

**Why not Auth0** (ADR 0006): the owner asked on 1 January 2027 for a sign-in of ktrader's own by mail, for the few people whom only the owner adds. That decision
stays for customers who sign up by themselves, which nobody can here. Both end in one session and one table of users, so a later change touches the
pages of the sign-in and not what belongs to whom.

`getViewer()` in `packages/db` says who the owner is, for the jobs and the bot. Who the request at hand comes from
is for `app/owner.ts` to say, and their storage comes from `server/storage.ts`.

## Customers

Most of this document is about the owner's own account. ktrader is becoming a paid product for many customers:
`docs/platform.md` has the design, the source rights and the launch gates that decide when a customer may see real data.
What belongs to whom, and how it is kept apart, is in `docs/tenants.md`.

## Screens and their frames

`app/layout.tsx` holds what every screen shares: the theme and the live data.
Each part of the app brings its own frame, so moving between them keeps the
live data running:

| Folder               | Frame                                                                     |
| -------------------- | ------------------------------------------------------------------------- |
| `app/(app)/`         | Rail, status bar and tabs (`components/shell/app-shell.tsx`)              |
| `app/settings/`      | The settings' own sidebar and page (`components/settings/shell.tsx`)      |
| `app/shared/`        | Its own: a header over the one page of a member (`shared-strategies.md`)  |
| `app/sign-in/`       | None: one thing in the middle (`components/shell/stand-alone.tsx`)        |
| `not-found`, `error` | None at the root. `(app)` and `settings` show an error in their own frame |

The brackets keep `(app)` out of the address: `app/(app)/bot/page.tsx` is
`/bot`. Only route files live there. What a page needs besides stays in
`app/bot/` and the like.

### Asset classes and contract types

The app is laid out by asset class (crypto, stock indexes), then by contract type (Bitcoin,
15-minute up or down). `KALSHI_SERIES` in `packages/kalshi/src/series-rows.ts` is the one list of them, and
`contract-kinds.ts` beside it gives each its class, asset and kind. A row there gives a
contract type its place in every list and a page of its own. No page
names a series, except for the live odds that only Bitcoin's contracts have (`hasLiveOdds`).

| Page                    | Answers                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `/`                     | How each account does, whether that gets better or worse, and every market being traded                                   |
| `/markets`              | Which contract types there are, and who trades each                                                                       |
| `/markets/<contract>`   | One contract type: the bots, the live odds, each strategy against its test, newest trades                                 |
| `/bots`                 | Every bot: its share of the capital, its trades and its profit against the tests                                          |
| `/bot`                  | One bot: the profit and loss of its run against the tests, what it does now, its settings                                 |
| `/strategies`           | What can be traded, best first in each asset class, and the record of paper and real money                                |
| `/strategies/<version>` | One version: every run it took part in, its tests, and its rule                                                           |
| `/lab`                  | What the research found: unused results, what runs or waits, the newest, each subject                                     |
| `/lab/experiments`      | Every experiment of the registry, newest first, and each on `/lab/experiments/<id>`. `/lab/experiments/new` registers one |
| `/lab/changes`          | Every change to the trading, with its reason and what came of it                                                          |
| `/lab/strategies`       | The strategies, and on `/lab/strategies/<id>` each version, what is new in it, and its tests                              |
| `/lab/bench`            | How far each strategy is, from a paper bot to real money, its evidence, what it needs and its last moves                  |
| `/lab/gaps`             | What the gap scanner finds on paper, and its switch (`docs/gap-scan.md`)                                                  |
| `/lab/odds`             | How ktrader makes up its mind, and how good its odds have been                                                            |
| `/shared`               | For a member: what is shared with them, and their bot (`docs/shared-strategies.md`)                                       |

`contractPath` in `apps/web/app/trading/contracts.ts` makes the address, such as
`/markets/btc-updown-15`. `/levels` leads to the page that took its place.

`tradingOf` in `apps/web/app/trading/model.ts` joins what the bots trade with the tests,
once, for all of these pages, and each shows another part. So two pages never disagree about
a number, and none is a copy of another: before you put a block on a second page, link to the
page that has it. Its number for real money is that of every bot with real money together, and
its number for paper that of the main paper bot alone (`countsForSide` in
`packages/core/src/bots/list.ts`). Each other paper bot stands with its name beside them and is
never added. An agent does not get those: one can be in a blind test (`isShownTo` in
`apps/web/app/strategies/bot-readings.ts`).

The dashboard at `/` is a row of numbers to watch for each account, real money first and
never added to paper: profit, return, win rate, trades, profit per trade, fees and largest
fall. Each number has its line over the period beside it and says Better, Worse or Same
against the period of the same length before (`pulseOf` in
`packages/core/src/records/pulse.ts`). `pulsesOf` in `apps/web/app/trading/pulses.ts` works
that out for 7 days, 30 days and all time inside `tradingOf`, so the switch on the page only
picks one and `trading_overview` tells the same numbers. `PulseTiles` in
`apps/web/components/pulse-tiles.tsx` draws the row from any pulse, and two charts below it
show the profit of the period as it added up and day by day, with a scale for each account.

### Explanations

A page shows numbers, names, states and controls. What explains one of them stands behind the
icon beside it: `Explain` in `packages/ui/src/kit/explain.tsx`. It opens a small panel when
the pointer rests on it, on a press and from the keyboard. With more than about three
sentences it opens a window (`isLong`). `Panel`, `PageHeader`, `Field` and `StatTile` take the
words as `explain`, `details` or `hint`, and place the icon by themselves.

In sight stay: what went wrong and what to do now, what a dialog is about to do, why a list
is empty, and the notice of CFTC Rule 4.41 beside a performance number. A short live fact goes
into `fact`. The words behind an icon are in no HTML until it opens, so a unit test that reads
them draws the stand-in `@ktrader/ui/testing/explain`.

The account menu (`components/shell/account.tsx`) sits at the end of the status
bar and at the foot of the settings' sidebar. It shows the avatar and the name
from `getProfile()`, and leads to the settings.

### The status bar

It is on every page of `app/(app)/`. Every one of them has both accounts and the chip with the
open markets. `barOf` in `components/shell/bar.ts` says what comes on top: Bitcoin's price on
the pages with its live odds alone, and the clock and "buy or not" only on the page of its
15-minute contract and on Flow.

- **The chip:** Bitcoin's 15-minute contract: the side that is more likely with the chance, and
  what that side costs (`components/shell/market-chip.tsx`). Kalshi's price stands in while
  ktrader has no odds of its own. It is grey then, and the bar says so.
- **The open markets:** a press on the chip lists every market that is active, with the time
  left, the prediction, the price of both sides and the way to its page. `openMarkets` in
  `app/coins/open-markets.ts` decides what is active: the open 15-minute contract of every
  followed coin, and of each of Bitcoin's hourly ladders the contract nearest to the price.
  Bitcoin comes from the browser's own feed. The rest comes from `GET /api/coins`: Kraken's
  price, Kalshi's open contract, and the newest odds that a bot had for it. It is asked only
  while the list is open or the browser has no quote for Bitcoin. The chip is Bitcoin's row of
  that list, so the two cannot differ.
- **Buy or not:** what the bot's rule makes of the contract right now, with the
  side, the price and the expected profit per contract after the fee. It leads to
  the contract at Kalshi. `ruleNow` in `packages/core/src/call-now.ts` asks the same
  function that the bot buys by. The rule is the one of the real-money bot while that
  is started, and else the one of the paper bot. The bot itself decides once in every
  turn of its rule and holds what it buys to the result, so that is what its results
  are about. For a strategy on nightly numbers the bar says nothing here: the desk has
  only the fixed ones, so its odds are not those of the bot.
- **Real and paper:** what each account is worth: its cash, and what is open at
  what it cost. `totalOf` in `app/bot/accounts.ts` is the only place that works it out, and the
  bar shows it as it is. The icon beside the real account says how much of it lies where the
  bot cannot use it yet (`elsewhere` in `AccountTotal`).
  `GET /api/bot/accounts` reads it every ten seconds from the status of the two bots. When a
  bot has gone quiet, its last total stays with the time of it.

The chip and the rule's answer are renewed every three seconds together
(`useHeldDesk`), so that they can be read. In practice mode the accounts are left out.

## The settings area

`apps/web/lib/settings/registry.ts` lists every setting: domains, their pages,
the sections of a page and its fields. Everything else follows from that list:
the sidebar, the addresses (`/settings/<slug>`), the titles, the forms, the
types, the defaults, what is read from storage and what the server accepts.

| File                             | What it does                                                           |
| -------------------------------- | ---------------------------------------------------------------------- |
| `lib/settings/registry.ts`       | The list, and the `Settings` type worked out from it                   |
| `lib/settings/fields.ts`         | The kinds of field and what each accepts: choice, switch, info, custom |
| `lib/settings/values.ts`         | Defaults, and what is let in from storage or a request                 |
| `lib/settings/access.ts`         | What somebody's plan includes. Asked on the server                     |
| `lib/settings/who.ts`            | Whose settings this browser keeps, and when they are cleared           |
| `lib/settings/account.ts`        | Keeps the browser and the account in step                              |
| `components/settings/fields.tsx` | One renderer for each kind of field                                    |
| `app/api/settings/`              | Reads and saves what belongs to the account                            |

The page Agent is the exception: one `custom` field with a list of keys and a form of its
own (`components/settings/agent-keys.tsx`), kept by `/api/agent/settings`. `docs/agent.md` has it. The page Users is made the same
way (`components/settings/users.tsx`). It has `needs: "system"`, so it is not in the sidebar of anybody else, and for them its address shows
that there is no such page.

**Where a choice is kept.** Every field has a `scope`. `device` stays in this
browser: sound, notifications. `account` follows the person: how the watch counts
false alarms. Both are in the browser's storage, under the id of the
account (`ktrader.account.<id>.settings`), because the
page and the worker go by that copy. A change there counts at once and without
a network. Account settings are then saved through `POST /api/settings` in the
`settings` table. When the browser and the account differ:

1. A change made here that the account has not got yet wins.
2. Otherwise the account wins.
3. Where the account holds nothing, a choice made here before is carried over.

What could not be saved is remembered by name (`ktrader.account.<id>.unsaved`),
shown on the page with "Try again", and sent the next time the account answers.
Without `DATABASE_URL`, and in practice mode, everything stays in the browser
and the page says so. A change made then is saved to the account the next time there is
one to save to.

**What a plan includes.** Every field names the `Feature` it needs, or null. The
server asks `can(viewer, feature)` before it saves, and the page shows a locked
field with a lock and one sentence. The owner may use everything, so today the
locked state only shows in the gallery (`/kit`). There are no plans yet.

**How to add a setting**

1. Add an entry to a section in `registry.ts`: `type`, `key`, `label`, `help`,
   `default`, the limits or options, `scope` and `needs`. It then has a control,
   a type in `Settings`, a check on the server and a place in storage.
   A database change is not needed. Never rename a `key`: saved choices go by it.
2. Use it: `useSettings()` in a component, or `settings` in the worker, which is
   told about every change.
3. A new page is one more entry in a domain. A new kind of field needs an
   interface and a check in `fields.ts` and a renderer in
   `components/settings/fields.tsx`. The compiler names what is missing.
4. A number shown beside it is computed in `packages/core`, never in the
   component.

The limits of the bot are not settings of this kind. They stay on the Bot page.

## Errors in the log

An error on the server that a person only sees as "Try again in a moment" leaves
one line of JSON in the log, so that a wrong password, a schema that does not fit
and a store that is down can be told apart. The answer to the browser never says why.

- **Where to read them.** On our own server: `journalctl -u ktrader-web`. In Vercel, open the project and choose Logs. Search for
  `request_error`. `vercel logs` shows the same lines in a terminal. Vercel keeps
  them for a limited time that depends on the plan. On your own machine they are in
  the terminal that runs the app.
- **What a line holds.** `route` and `method`, `requestId` (Vercel's own
  `x-vercel-id`, the load balancer's `x-amzn-trace-id` on our server, null elsewhere), `doing` (what the server was doing) and `causes`:
  the error and what caused it, outermost first, with a `code` where there is one.
  Postgres says `28P01` for a wrong password and `42P01` for a missing table.
- **Refused changes.** When an account asks for a change that it does not include, such
  as a command for a bot, one line has the `event` `request_refused` with the `account`
  and the `reason`. The list of commands on the Bot page belongs to one account, so
  nobody else can write into it.
- **Uses of a capability.** Each one leaves a line with the `event` `capability_called`: `docs/agent.md`, "The doors
  for programs".
- **What it never holds.** `withoutSecrets` in `apps/web/server/secrets.ts` hides the
  value of every secret setting. The part of the address behind the question mark,
  the body and the values of a query are left out. A setting whose name ends
  in `_KEY`, `_TOKEN`, `_SECRET` or `_PASSWORD` is hidden by itself. Add any other secret one, such as
  an address with a password in it, to `SECRET_NAMES` there. Next.js also prints an error that nobody caught,
  in its own words and with nothing hidden. So catch what a store or a database
  throws, and call `logError`.
- **Who writes them.** `logError` in `apps/web/server/log.ts`. `server/http.ts` calls
  it for every route made with its helper, and the Bot, Backtest and Kalshi check
  code calls it where a caught error becomes an answer. What nobody catches, in a
  page or a route, goes through `apps/web/instrumentation.ts`. That line also has
  `file`, `kind` and `digest`, the number that Next.js gives the error.

Any other code that catches an error leaves no line, unless it calls `logError` itself.
A scheduled job writes its own line, `job_run`: see `docs/jobs.md`.

## Environment variables

| Variable                                              | Where    | Needed for                                                          |
| ----------------------------------------------------- | -------- | ------------------------------------------------------------------- |
| `KALSHI_API_KEY_ID`, `KALSHI_PRIVATE_KEY`             | web, bot | Live prices. For the bot also real orders                           |
| `KALSHI_DEMO_API_KEY_ID`, `KALSHI_DEMO_PRIVATE_KEY`   | bot      | Practice trading on Kalshi's demo exchange                          |
| `KALSHI_TRADE_API_KEY_ID`, `KALSHI_TRADE_PRIVATE_KEY` | bot      | Another key for real orders, in place of the first                  |
| `KALSHI_TRADE_SUBACCOUNT`                             | web, bot | The account of real orders until one is picked                      |
| `CONTRACT_PACKAGES`                                   | bot      | Odds from packages of contract types (`docs/bot.md`)                |
| `VAULT_PUBLIC_KEY`                                    | web      | Keeping a person's own Kalshi key (`docs/operations.md`)            |
| `DATABASE_URL`                                        | web, bot | Permanent journal, saved rules, bot history                         |
| `DATABASE_OWNER_URL`                                  | web      | The login of the deploy step (`packages/db/scripts/README.md`)      |
| `BLOB_STORE_ID`                                       | web      | What was learned, backtest data, bot control                        |
| `BLOB_READ_WRITE_TOKEN`                               | bot      | The same store, from outside Vercel                                 |
| `CONTENT_POLICY`                                      | web      | `block` makes the content policy block (`docs/web-on-aws.md`)       |
| `DOCUMENTS_BUCKET`, `AWS_REGION`                      | web, bot | An S3 bucket in place of the Blob store                             |
| `CRON_SECRET`                                         | web      | Scheduled jobs                                                      |
| `OWNER_ACCESS_KEY`                                    | web      | Signing in. At least 32 characters                                  |
| `MAIL_FROM`, `SITE_URL`                               | web      | Signing in and inviting by mail ("Signing in by mail")              |
| `OWNER_LOCK`                                          | web      | `off` opens a production build on your own machine                  |
| `BOT_ALLOW_DEMO`                                      | bot      | Trading on Kalshi's demo exchange, and only there                   |
| `STELLA_URL`, `STELLA_TOKEN`                          | web      | The in-app agent (`docs/agent.md`)                                  |
| `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`             | web      | Its model, when no key is saved in the settings                     |
| `AGENT_ACCESS_TOKEN`                                  | web      | MCP and the command line                                            |
| `KTRADER_MCP_TOKEN`                                   | web      | MCP alone. At least 32 characters                                   |
| `KTRADER_WIDGET_TOKEN`                                | web      | The widgets on the owner's iPhone and Mac. At least 32 characters   |
| `AGENT_TURN_LIMIT_USD`                                | web      | Another limit for one message to the agent                          |
| `SHEPHERD_WAKE_LIMIT_USD`                             | web      | The shepherd, and what one wake may cost                            |
| `SHEPHERD_RESEARCH_HOURS`                             | web      | How often the shepherd does research                                |
| `SHEPHERD_TAKES_TICKETS`                              | web      | `yes`: the shepherd works for the factory too                       |
| `SOURCE_CONTACT`                                      | web      | News and release dates from BLS (`docs/jobs.md`)                    |
| `JOURNAL_LIMIT_MB`                                    | web      | How far the database may fill (`docs/jobs.md`)                      |
| `RECORDER_*`                                          | web      | The record and pack jobs (`docs/recorder-on-vercel.md`)             |
| `DATABASE_CA`                                         | web, bot | Our own Postgres, where no file can be named: its authority's PEM   |
| `DATABASE_POOL_SIZE`, `KTRADER_*`                     | web      | Our own server in place of Vercel (`docs/web-on-aws.md`)            |
| `BOT_SHIFT_MINUTES`                                   | bot      | A process that hands over after this long (`docs/bot.md`)           |
| `BOT_JOURNAL_DIR`                                     | bot      | The journal on the server's own disk (`docs/bot-on-aws.md`)         |
| `BOT_PLACE`                                           | bot      | Set by the server's unit only, never by hand (`docs/bot-on-aws.md`) |

Every one is optional but `OWNER_ACCESS_KEY` on a production build: without it
the app stays locked for everybody (see "The owner lock"). `pnpm dev` is open
without it. For the rest, the page shows what is missing and what it would add.
On the backend `DATABASE_URL` holds the login of the app, `ktrader_runtime`, and not that of
the owner of the tables: it reads and writes rows and cannot make or change a table.
`DATABASE_OWNER_URL` holds `ktrader_migrator`, which only the deploy step signs in with
(`packages/db/scripts/README.md`). A frontend holds no database (`docs/web-on-aws.md`).

Vercel sets `BLOB_STORE_ID` itself when a Blob store is connected, and the Blob library then
signs in with the deployment's own identity. The storage code must accept either Blob setting.

`DOCUMENTS_BUCKET` keeps the documents in a private S3 bucket (`packages/db/src/blob.ts`,
`packages/db/src/s3-documents.ts`). It wins over both Blob settings, and set wrongly it is
an error and never the Blob store. Web app and bot must name the same store, or neither
sees what the other wrote. The bucket is a general purpose one, in the region
`AWS_REGION`. The machine's role signs in and no key is a setting: it needs
`s3:ListBucket` on the bucket, and `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject`
on what is in it. Without `s3:ListBucket` S3 answers 403 for a document that does not
exist, which reads as a failure and not as "none".

A new `OWNER_ACCESS_KEY` can come from `openssl rand -base64 36`. It counts once the app has
started again, on Vercel after the next deployment.
