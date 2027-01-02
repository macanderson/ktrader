# The bot

The bot is the only part of ktrader that may place an order. It is a process of
its own (`apps/bot`). It runs any number of bots for its owner side by side: some trade
real money on Kalshi, the others trade on paper. Each trades the strategy its owner
assigned to it, with sizes and limits of its own, and has its own runs and its own
profit. The process can trade on Kalshi's demo exchange instead when its environment
says so.

This page says how it works, what it writes down, how to read gate 4 from its
log and what the tests prove.

## What it does

The process joins the live stream (`packages/live`), runs the engine, and looks
at everything four times a second, for each bot. One look does this, in this order:

1. Holds the lease, or waits for it. Exactly one process trades at a time.
2. Reads the commands (`control.json`) every five seconds. See "Many bots" for the
   paper bots of the list.
3. Takes in what the gateway reported: fills first, then the state of orders.
4. Books results of markets, once no order of that market can still trade.
5. Decides whether a run starts, goes on or ends.
6. Asks the rule (`stepRule`) what it wants on every open market, and passes
   every order through `checkOrder` with the limits.
7. Saves its books with the new orders in them (`state.json`).
8. Adds the new lines to the signal log.
9. Only then sends the orders, cancels and renewals.
10. Writes its status (`status.json`) and, with a database, the run's history.

A look waits a quarter of a second at most for the commands and for the status
(`storeWaitMs`). When the store is slower the look goes on, and the answer counts at the
look after it came. Only the first read of the commands is always waited for, and so is
the last status of a shift. Steps 7 and 8 are always waited for, because no order may
leave before them.

If step 7 or 8 fails, nothing is sent. The order stays in the books as one that
never left, and the rule tries again with a new id.

## Starting it

```bash
pnpm --filter bot start      # one process, until it is told to stop
BOT_SHIFT_MINUTES=50 pnpm --filter bot start   # a shift of 50 minutes
```

`SIGTERM` or `SIGINT` ends it cleanly: it stops placing orders, cancels what
waits, saves, gives the lease up and exits.

`docs/bot-on-aws.md` puts it on a server in AWS, which is where the paper bot
is meant to run.

Each bot is off until its owner starts it on the Bot page. It never takes a command
from the browser. The web app writes `control.json`, and the bot reads it.

### Settings

All of them are read from the bot's own environment at start. A setting that is
wrong stops the start with exit code 78 and a list of what to fix. With
`NODE_ENV=production`, as in the image for the server, the bot also refuses to
start without a store that it shares with the web app or without a Kalshi key.

| Setting                                               | Default | Meaning                                                             |
| ----------------------------------------------------- | ------- | ------------------------------------------------------------------- |
| `BLOB_READ_WRITE_TOKEN`                               | none    | The web app's Blob store. Needed in production without a bucket     |
| `DOCUMENTS_BUCKET`, `AWS_REGION`                      | none    | The web app's S3 bucket. It wins over the Blob store                |
| `KALSHI_API_KEY_ID`, `KALSHI_PRIVATE_KEY`             | none    | Live prices through the socket, and real trades                     |
| `KALSHI_TRADE_API_KEY_ID`, `KALSHI_TRADE_PRIVATE_KEY` | none    | Another key for real trades. It is used in place of the one above   |
| `KALSHI_TRADE_SUBACCOUNT`                             | none    | 0 to 63. The Kalshi account of real money until one is picked       |
| `BOT_ALLOW_DEMO`                                      | off     | `true` connects this process to the demo exchange, and to that only |
| `KALSHI_DEMO_API_KEY_ID`, `KALSHI_DEMO_PRIVATE_KEY`   | none    | The key for the demo exchange                                       |
| `BOT_SHIFT_MINUTES`                                   | none    | 1 to 1440. The process hands over after this long                   |
| `DATABASE_URL`                                        | none    | With it, runs, orders, fills and the equity curve go to the journal |
| `CONTRACT_PACKAGES`                                   | none    | Packages with odds: see "Strategies that go by a package"           |

`DATABASE_URL` holds the login of the app, `ktrader_runtime`, and not that of the owner of the
tables: the bot cannot make or change a table (`packages/db/scripts/README.md`).

What a bot trades, how much and within which limits is not set here. The owner sets
all of it on the Bot page and the Strategies page, and nothing in the code or the
environment overrules that.

A switch is on with exactly `true`. Any other value that is not empty or `false`
is a mistake, and a mistake never switches something on. One process reads the prices
of one exchange. With `BOT_ALLOW_DEMO=true` it therefore trades neither on paper nor
with real money.

Without `BLOB_READ_WRITE_TOKEN` and `DOCUMENTS_BUCKET`, a process on a developer's computer keeps its
documents in `data/documents/` of the repository, which the web app in
development reads too. That folder is git-ignored.

### Trading along by hand

On the page of Bitcoin's 15-minute contract the status bar says whether the bot's rule would
buy the open one, which side and at what price (`docs/architecture.md`, "The status bar").
To do what the bot does: look at the end of each minute, buy when it says so, at that
price or less, and hold to the result. A high chance alone is no reason to buy. A side
that wins 9 times in 10 loses money at 92¢.

## Many bots

`bot/<user id>/bots.json` is the list of bots (`BotList` in
`packages/core/src/bots/list.ts`, read and changed by `readBotList` and `changeBotList`
of `@ktrader/db`). Without that document there are the two bots from before the list, with
the ids `real` and `paper`. They stay on it. Every other bot has an id like `b0a9z1`.

**Paper bots.** Each has an account of its own, and any of them may trade the same
markets. Ten of them share a thread (`PAPER_BOTS_A_THREAD` in `apps/bot/src/crew.ts`). The first
thread of the process runs the first ten and reads the list of bots for all threads. A paper bot
keeps its thread until the process ends.

**Every strategy version has a paper bot of its own**, so that its trades on prices of the day can
be held against its tests (the owner's decision of 30 December 2026). `versionBots` in
`apps/web/app/bots/each-version.ts` says which bots are missing. A version has one when a paper bot in use
trades it and nothing else, whoever made that bot and also while it is stopped. The list notes the
version that a bot was made for, and when it is put away the one that it traded alone last (`ListedBot.version`):
nobody makes a bot for that one again. A version that the
owner deleted gets none. Such a bot trades every contract type that its version is tested on and a bot can be
given, each with a whole stake.
The missing ones are made with one button on the Bots page, or by an agent: `bots_list` has the call for
each under `versionsWithoutPaperBot`, and the shepherd carries them out. No timer, deploy or migration
makes or starts one.

**Bots with real money** share the account at Kalshi:

- **A share of the capital.** The capital is the cash at Kalshi plus what the open
  positions of these bots cost, read again before every turn. Each bot has a share of it on
  the list, and the shares add up to 100 percent. A bot that is off leaves its share to
  those that are on, in their proportions, so all of the capital is always in use
  (`allotted` in `packages/core/src/bots/capital.ts`). A profit of one bot is capital for
  all of them.
- **In its books a bot has an account of its own.** `shareCapital` in
  `apps/bot/src/shared-capital.ts` stands between the bot and the exchange: the bot sees
  its part in place of the cash, and only the positions on its own series. Sizes, limits
  and "Money in and out" work on that as they do for one bot alone. New shares are money that
  moves: no profit, no loss, and no new run. The status has the capital and the part.
- **One contract type each.** A bot with real money that is made for the list trades one
  series. The bot `real` trades what its plan names and no other bot has. Two of them never
  trade the same series (`seriesProblem`), because Kalshi adds YES and NO of one account
  together, and then neither bot could tell what is its own. The bot refuses to open there too
  (`Crew.seriesTaken`).
- **A thread each** (`apps/bot/src/threads.ts`). A slow look or an error of one bot holds up
  no other. A thread that dies starts again after five seconds and goes on with the books
  of its bot. The threads tell each other over a channel which bot is on and what it trades
  (`apps/bot/src/crew.ts`). A bot that has said nothing yet counts as on, so right after a start
  a bot may use less than its part and never more.
- **Each may trade in another account at Kalshi** ("A subaccount of its own"). Only bots in the
  same account share its money, and one that is alone there uses all of it (`sharersOf`).
  A bot that is made trades in the account of the bot `real`, or in the one that was asked for
  (`accountOfNew` in `apps/web/app/api/bots/changes.ts`).
- The capital is the cash on the exchange of the bot's contracts. Bots whose contracts are on
  different exchanges of Kalshi each share the cash of their own.
- **One bot brings the cash** from Kalshi's other exchanges to its own: the first one on the list
  that is on and may do so (`cashPeers` in `packages/core/src/bots/capital.ts`). It never takes
  any from an exchange where another bot that is on trades, and moves nothing before each of
  those has said where it trades. A bot that is off keeps no cash there. While several are on, cash counts
  for a stake once it has arrived.

**The list is read every five seconds.** A bot that is added begins within seconds. One that
is put away hands over and ends, and its documents stay. A list that cannot be read changes
nothing. When a command of a listed bot is written, the list notes its revision, and a paper
bot of the list reads its commands only then, and else once a minute. A bot with real money
reads its own every five seconds, whatever the list says.

**The id of a run ends with the id of its bot** (`newRunId`, `botOfRun` in
`packages/core/src/bots/run-id.ts`), so a run, its orders at Kalshi and its rows in the
database name their bot. The runs of `real` and `paper` have their ids as before.

**The image runs one bundled file** (`apps/bot/deploy/bundle.mjs`), because each thread
that reads the TypeScript files needs three times the memory. Only the process that learns in
place of the web app reads them, in the image too.

A process from before the list does not know it and runs the two old bots only. `listed` in
the status says that a process reads it. Until one does, no bot can be made: nobody would
run it.

**What can be done to the list**: make a bot, rename it, share out the capital, put a bot
away. `changeBots` in `apps/web/app/api/bots/changes.ts` does each, for `POST /api/bots` and
for the capabilities `bot_create`, `bot_rename`, `bot_shares_set` and `bot_put_away`. Every
change is a line of the record `bot/<user id>/list-record/` before it is made, with
who made it (`list-log.ts` there), and `bots_list` tells the newest ones. What a bot then
trades goes through its own commands, as for the two old ones, and they name the same giver.
Every address about one bot takes `?bot=<id>`.

### What a run made, and whether that is what the tests found

`GET /api/bots/run` and `bot_ledger` answer both for one run of one bot. `GET /api/bots` and
`bots_list` do for the newest run of each, and `GET /api/strategies/runs` and
`strategy_runs` for every run that one strategy took part in. `GET /api/bots/summary` and
`bots_summary` sum it up for a quick look, with what the open trades stand at right now
(`packages/core/src/records/open-profit.ts`). The widgets of `apps/widget` show that.
Paper there is the main paper bot alone (`MAIN_PAPER_BOT`, the owner's decision of 1 January 2027),
and the Bots page folds the others away. The other paper bots try out strategies that often make
the same trade, so a sum of them counts one bet many times. `bots_summary` still lists each one.

- **The ledger** (`packages/core/src/records/run-ledger.ts`): one trade is one strategy on
  one side of one contract. It has what was bought, what was sold or that it was held to
  the close, the fees, the profit, and the edge at the trade: what a contract was worth by
  the odds that its strategy goes by minus what it cost with its fee. The edge comes from the
  signal log, which has both of our odds on every line: the blended ones lie near the price, so
  they would show next to no edge for a strategy that buys by the model's own. A
  strategy that goes by the price alone has none. A sale of a later run of the bot shows
  in the trade of the run that bought, and the later run has no trade for it.
- **Trades against the tests** (`againstTest` in
  `packages/core/src/strategy/against-test.ts`): how many the run found, how many the tests
  of the same strategies on the same contracts would have found in that time, and how far
  that number can be off by chance. Only days of the test from before the run count, so a
  test that is made again later changes nothing.
- **Profit against the tests**: what one contract made beside what it made in the tests,
  with the same words as everywhere (`compareWithTest`).

- **Month by month against the projection** (`projectedMonths` in
  `packages/core/src/strategy/projected-months.ts`, `months` of the run): what each New York month
  of the run made, split into its three causes. `markets` has how many it found beside how many the
  tests from before the run had projected, without a range, because the pace drifts and the tests
  cannot say how far. `projected` is the range in dollars at the markets found and at the bot's own sizes,
  from the low end with no edge left to the high end with all the edge, as `projectionWords` does. It is a
  description: a stake that follows the account makes the losses after a good start weigh more, so
  such a month ends low in dollars more often than its edge deserves, and a test of small orders leaves out what a
  large one costs. `edge` is the same for one contract, every market weighing the same, and `verdict` goes by it
  alone. Below the low end with all the edge it says so, above the high end with no edge too, each with the
  rate at which luck alone does it (5 of 100 months), and between the two it cannot tell. A month that goes on has no
  verdict. Months are looked at one after another, so a low one within a year is no surprise.
  `made` and `trades` are of the same strategies as the range. One that never traded in its test has no projection,
  so its trades stand apart in `rest`. A run with a strategy that has no test from before it has no months, nor has one
  whose strategies never traded in their tests: `months` is then the reason (`NothingProjected`).

All are worked out from the nightly tests (`readVersionTests` in
`packages/live/src/version-tests.ts`), for each strategy of the run and for all of it.

## The documents

The paper bot's live under `bot/<user id>/` in the private store, those of the bot
with real money under `bot/<user id>/real/`, and those of every other bot under
`bot/<user id>/bots/<bot id>/` (`botFolder` in `packages/db/src/bot-owner.ts`). So no two
bots share a command, a book or a log. The owner's own prices are about contracts and not about a bot, so there is one
list of them, beside the paper bot's documents. Shapes are in `packages/core/src/bot.ts`
and `packages/db/src/bot*.ts`. In the database, runs with real money have the mode `live`.

| Document                         | Written by    | Holds                                                                |
| -------------------------------- | ------------- | -------------------------------------------------------------------- |
| `control.json`                   | the owner     | `BotControl`: on or off, mode, plan, limits, money, the permission   |
| `status.json`                    | the bot       | `BotStatus`: what it is doing, its numbers, why it is stopped        |
| `state.json`                     | the bot       | `BotSaved`: the lease, the books, every order, the log's end         |
| `signals/<first seq>.jsonl`      | the bot       | The signal log, 200 lines to a file                                  |
| `signals/months/*.jsonl.gz`      | the bot       | The signal log of past months, one compressed file for each          |
| `signals/checkpoints.json`       | a check       | How far the signal log was checked                                   |
| `activity.json`                  | the bot       | The live log: its newest 500 lines                                   |
| `turns/<hour>.json`              | the bot       | What every turn was counted as, for the capture ledger               |
| `study/<day>/<time>.jsonl`       | the bot       | What studies of its fills need: "Notes for studies" below            |
| `event-ages/<day>/<time>.jsonl`  | the bot       | How old prices and trades were when it had them, per tenant          |
| `predictions/<day>/<time>.jsonl` | the bot       | What each decision on paper was made from: "Predictions" below       |
| `command-record/<number>.json`   | the web app   | The list of commands: who told the bot what, and the outcome         |
| `commands/<year>-<month>.json`   | nobody        | The same from before January 2027. Read, and never written again     |
| `account-record/<number>.json`   | the web app   | What else was changed on a page or by an agent. One for the account  |
| `bots.json`                      | the Bot page  | The list of bots, and which commands are new. One for all of them    |
| `list-record/<number>.json`      | the web app   | What was done to the list, and the outcome. One for all of them      |
| `list-changes/<month>.json`      | nobody        | The same from before January 2027. Read, and never written again     |
| `own-trades.json`                | the Bot page  | What the owner paid when they bought by hand. The bot never reads it |
| `books-check.json`               | the books job | What the comparison with Kalshi found. No bot ever reads it          |

The list of commands is the web app's audit log (`apps/web/app/api/bot/audit.ts`).
The bot never reads it, and ends its run as `stopped_by_owner` after any stop that it is told, also one by
an agent: who gave a command stands only here (`by`). A command is written there before `control.json` is
changed, and what came of it is added afterwards: done, refused or failed. A
line without an outcome means the answer got lost, so the command may or may
not have arrived. A stop is carried out even when it cannot be written down, and the
page then says that it is missing from the list. Every other command is not carried out
without its line.

The list of commands is a record that only grows, like the record of the list of bots and that of the account (`apps/web/server/record/record.ts`): an outcome is a line of its own,
100 lines make a page, and a full page is never written again. Each line carries the checksum of the one before it, and
`head.json` beside the pages says where the record ended. So `checkRecord` finds a line that was changed, taken out or put
in, and `record_read` tells it. It is no signature: whoever can write to the store can write the whole record anew.

A command can name the `revision` of `control.json` that it was made for (`onRevision`). When that has changed since,
it is refused and nothing changes. The forms for the trading settings and the limits name the one that they were
opened on, because they replace what they show as a whole: `SentCommand` does not take one without it. A stop is never refused for it.

A missing or damaged `control.json` reads as off. A bot that is running obeys that only when
the file is missing. When it is damaged, the bot goes by the last commands it could read until
a stop ("Commands that cannot be read" below). A damaged one also loses what the owner
chose: the strategy, the trade size and the limits. Until each of them is saved again,
`control.json` names the missing ones under `lost`, and a start is refused with a reason
that the page shows. This is the same with real money and on paper, so a start never
trades the standard settings in place of the owner's. A stop always works. The paper
run can start as well, because it brings settings of its own.

### Commands

The Bot page and the Strategies page call these functions of `@ktrader/db`. Each one
changes `control.json` of the bot whose owner it gets (`BotOwner`, made with `ownerOfBot`)
and raises its `revision`.

| Function                                                       | What it does                                                                                                                                                                          |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `armBot(store, owner, now, forMs, withMoney)`                  | Starts the bot on the strategy it is assigned, until `now + forMs`, or until its owner stops it with null. Ends a paper run                                                           |
| `stopBot(store, owner, now, sells)`                            | Switches the bot off (`enabled: false`). The run ends as `stopped_by_owner`, and what waits is canceled                                                                               |
| `assignRule(store, owner, now, rule)`                          | Another strategy. A bot that is on changes over at its next look. Ends a paper run                                                                                                    |
| `assignSet(store, owner, now, legs)`                           | Several strategies, each on its series with its share of the stake. A bot goes on with them the way it does after `assignRule`                                                        |
| `startOver(store, owner, now, plan)`                           | Paper only, as one change: a new account with `DEFAULT_MONEY` and `PAPER_LIMITS`, the plan on duty, and the bot on until its owner stops it. Ends the run that is on, a paper run too |
| `setBotLimits(store, owner, now, limits)`                      | New limits. They apply at the next look, also to a run that is under way                                                                                                              |
| `setBotMoney(store, owner, now, settings, limits, newAccount)` | The size of the trades and the limits, and on paper the account, as one change. See "Money and trade size"                                                                            |
| `startPaperRun(store, owner, now, isNew, forMs)`               | Starts the paper bot on the paper run, or lets it go on. See "The paper run"                                                                                                          |
| `setKalshiAccount(store, owner, now, subaccount)`              | Real money only: another account at Kalshi. See "A subaccount of its own"                                                                                                             |
| `clearBotOrder(store, owner, now, clientId)`                   | Gives an order without an answer up for lost. See "Orders"                                                                                                                            |
| `setBotPlan(store, owner, now, {mode, plan, flattenOnStop})`   | The rule, where to trade it, and whether a stop also sells. No page calls it. It is for the demo exchange                                                                             |
| `readBotControl(store, owner)`                                 | The commands as the bot reads them. A missing or damaged document reads as off                                                                                                        |
| `readBotStatus(store, owner)`                                  | The bot's last status. Null when it never wrote one                                                                                                                                   |

The Strategies page has the list "Setups" (`apps/web/components/strategies/setups.tsx`, one card each in
`apps/web/app/bot/best-setup.tsx`). It offers each bot the setups of `BEST_SETUPS` in `packages/core/src/strategy/catalog.ts`. Each shows the K
scores of its nightly test (`docs/jobs.md`, "The scores job") and the days of prices that they come
from, and names a strategy that is in the test only from a later day on. A bot with an older engine
gets the scores of the versions that it would trade. The highest K Profit Score stands first, and
among equal ones the setup that made more (`byKProfit` in `packages/core/src/account.ts`). While one
setup has no scores, all of them stand in the order of the list. Nothing else depends on the scores.
`readSetupTests` in `apps/web/app/bot/setup-tests.ts` reads them once, with the page, and for the
agent's `bot_status`.

Each setup has one button. It opens the list of those strategies with their K scores
(`docs/strategies.md`, "The K Profit Score and the K Safety Score"), and the button there sends them (`commandOfSetup` in
`apps/web/app/bot/setups.ts`):

- **On paper** it sends `start_over`, so one click opens one new account that all of them trade.
- **With real money** it sends `assign_set`, or `assign` for one strategy with the whole stake. That
  changes the plan and nothing else: when the bot starts, the size of its trades, and its limits stay
  the owner's. The nightly tests trade with the preset "No limits", and the card says so when the
  owner's settings are others.

`planOfSetup` takes of each strategy the first version that the bot's engine can trade (`bestFor`).
The list leaves out a setup that this bot cannot trade, and says that a newer bot trades it. It marks
the setup that the bot has. To offer another
setup, add it to the list. To offer a better version, put its id first in the `versions` of its
strategy.

**"Change strategies"** under "Settings" (`apps/web/app/bot/plan-editor.tsx`) edits all that a bot
trades: a line for each strategy with its rule, its coin, its share of the stake in percent, and
whether that share grows. `editOf` in `plan-set.ts` turns the plan into lines, and `parseEdit`
turns the lines into the legs of the command `assign_set`.

- The page names a rule and never sends one: `version:<id>` for the catalog, `plan:<checksum>`
  for a rule that only this bot's plan holds.
- A strategy that stays on its coin keeps its name in the plan, so its record and its measured
  edge go on. On another coin it gets a new name, and both start again there.
- One strategy with the whole stake on the series that its rule trades by default is a plan with
  one rule (`planOfLegs`), and not a set of one: the bot's order ids stay as they were.
- The button is there only for a bot that can read a set (`knowsSets`) and whose commands can be
  read.

After the owner's stop the bot holds its positions to the result, unless `flattenOnStop` is set.
It trades again only after a new start.

Whether a stop also sells is chosen in the stop dialog of the Bot page. The
choice goes into `control.json` in the same change as the stop. It belongs to
that stop: on paper `armBot` sets `flattenOnStop` back to false, so a loss limit does not
sell later because of it. The choice is there on paper only. With real money and on the
demo exchange the page does not show it, and what the bot holds goes to its result. The
bot stops in every case.

### Which strategy a bot trades

The page **Strategies** lists every strategy version that the owner did not delete ("The list and
what the owner deletes" in `docs/strategies.md`), each under its asset classes, the best one first. The owner's saved
rules, and any other rule that a bot has traded or was given, have a list of their own.
A row opens to its results, and a button in it assigns the strategy to the real-money bot or to
the paper bot. `docs/strategies.md` says how the results are worked out.

- A bot that is on ends the run of the old strategy and starts one for the new strategy
  at its next look, within seconds. What it holds stays in its account.
- A bot that is off trades the new strategy from its next start on.
- A bot that was assigned nothing takes `defaultPlan()` at its first start: version 5 of
  "Learned odds" in the catalog. It buys by the learned odds in every minute that
  qualifies, only the side that costs 70¢ or more, and its order may pay up to 10¢ more
  than the price it saw (`FAVORITES_PAY_MORE` in `packages/core/src/rules/favorites.ts`).
  `armBot` never replaces a strategy that was assigned.

The command names the strategy (`version:learned-odds@2`, `saved:<id>`, `run:<id>` of a
bot or `trial:<id>` of a backtest), and the server looks its rule up. `run:<id>/<leg>` is
one strategy of a run that traded several. A page never sends a rule.

**No button undoes a change that its page has not seen.** The editor of the strategies, "Assign",
the setups with real money and the proposals name the plan that its page read (`onPlan`, by `planKey` in
`packages/core/src/plan-key.ts`). Once the bot has another plan, the server refuses the command
with `plan_changed`, leaves the plan as it is, and answers with the bot as it stands (`botNow`).
The page shows that plan beside what the person had entered, asks again about it, and the next
press is made for it (`madeFor`). A proposal fits one plan only, so there the page brings new
proposals instead. The paper run has a name of its own, also when its rule was assigned before.

A press that is repeated because its answer was lost finds the plan that it asks for in place. It
is done then, and nothing changes: a paper run that began on that rule since goes on.

"Move both bots" is checked twice, because the new version assigns a picked strategy itself, minutes
after the press. The press names the plan of each bot that gets one (`moveTo` in
`apps/web/app/bot/release.ts`), and the server refuses it as above, for both bots at once. The move
keeps those names (`BotMove.onPlan`), and the new version compares them again at the end
(`assignPicks` in `apps/bot/src/release.ts`). A bot that has another plan by then keeps it, the move
still ends well, and the Bot page says which strategy was not assigned and why. An agent reads the same
in `versions.lastMove.problem` of `bot_status`.

Two commands name no plan, both on paper, because they replace everything on purpose:
`start_over`, and `paper_run`, which puts its frozen rule, its limits and a new account in place
of whatever the bot trades (one that is under way goes on). An agent may leave `onPlan` out, and
then its command replaces any plan.

### Money and trade size

The strategy decides what to buy, at what price and when. Everything about the
money is the owner's, in "Trading settings" on the Bot page: `BotMoney` in
`packages/core/src/money.ts`, next to the limits in `control.json`. Each bot has its own.

| Setting    | Meaning                                                                                   | On paper at first         | With real money at first  |
| ---------- | ----------------------------------------------------------------------------------------- | ------------------------- | ------------------------- |
| `bankroll` | What a new paper account starts with                                                      | $100                      | The cash at Kalshi        |
| `sizing`   | By the edge (`kelly`), a share of the account, the same money, or the same contracts      | half of the Kelly stake   | half of the Kelly stake   |
| `minTrade` | A smaller trade is raised to this                                                         | none                      | none                      |
| `maxTrade` | A larger trade is cut to this. Null for no cap                                            | none                      | none                      |
| `shares`   | The amounts that are shares of the account, in place of the sums of the same name         | none                      | none                      |
| `edge`     | Whether the stakes follow the measured edge, what the tests weigh, and how orders fade    | on, 1,000 orders, 30 days | on, 1,000 orders, 30 days |
| `moveCash` | Whether the bot brings the account's cash to the exchange of its markets. Left out for on | not used                  | on                        |

The values in the table are what a first start writes (`DEFAULT_MONEY`, `REAL_MONEY`, and
`DEFAULT_EDGE`), together with the limits under "Limits and stops". So the stakes grow with
the account from the first dollar on, and no limit is an amount of money until the owner
sets one. A real-money bot without stored settings used to start with 10 contracts in each
trade and a loss limit of $60 a day. It starts with half of the Kelly stake and no loss
limit now. Settings that are stored stay as they are, and the owner can change every one of
them at any time.

**An order is sized to the hundredth of a contract.** Kalshi takes orders down to 0.01
contract. The stake is divided by what a hundredth costs with its fee, and rounded down
(`stakeQty`). So an account of $1 stakes the same part of itself as one of $10,000, and one
loss does not end it. A stake that is too small for a hundredth buys one, when the strategy
holds nothing on that side and the cash pays for it. A hundredth costs less than a cent, so
the bot trades for as long as there is about a cent in the account. A sum in each trade that
does not pay for a hundredth buys nothing. A size in contracts is the number that the owner
typed.

**A market can take whole contracts only.** Kalshi's list of order errors speaks of such
markets, and nothing in a market says that it is one. So the bot learns it from the refusal
(`invalid_order_size`). It rounds the order down to whole contracts in the same turn, and
every later one on that market. A stake that does not pay for one contract buys nothing
there. The bot does not save this, so after a restart one more order is refused.

The numbers of this example are made up. YES is on offer at 80¢, which is 81.12¢ with the
fee, and the strategy puts it at 85%. Half of the Kelly stake is then 10.28% of the account:

| Account | Stake     | Buys               | Costs     |
| ------- | --------- | ------------------ | --------- |
| $1      | $0.10     | 0.12 contracts     | $0.10     |
| $100    | $10.28    | 12.66 contracts    | $10.27    |
| $10,000 | $1,027.54 | 1,266.69 contracts | $1,027.54 |

The Settings tab shows the same example with the owner's own settings, for the account as it
is now and for ten and a hundred times that (`exampleTrade`). The function that decides the
size of a real order decides this one too (`fitTrade`), with the same limits, cash and
smallest trade, and it names the limit that cut it.

- **By the edge.** The Kelly stake is the share of the account that grows it
  fastest over time when the odds are right. It is larger the more the odds beat
  the price. What the bot already holds on the same side of the same contract
  comes off the stake, because a rule that buys every minute would otherwise bet
  it many times over. The smallest trade still applies to each of those buys.
- **The account value** is the cash and what was paid for open positions. Sizes
  by the edge and by a share of the account grow and shrink with it, so money that is
  taken out or paid in changes the next stake.
- **An amount can be a share of the account.** The smallest trade, the largest trade, and
  each loss limit is a sum ("$25"), a share ("5%"), or off. A share follows the account.
  The two trades, the loss on one market, and the loss on everything open count from what
  the account is worth now. The loss of a day counts from what it was worth when the day
  began, the loss of the run from the start of the run, and the fall from the best point
  from what it was worth at that point. `limitsInForce` works out the sums at every look,
  and the status has them in `limits`. Money that is paid in or taken out changes none of
  the three shares: see "Money in and out, and trades by hand".
- **The largest trade and every limit count the most that an order may pay**, and not the
  price at that moment. A rule with `maxSlippage`, or one that pays up to its edge, names a
  higher price in its order. No fill then makes a trade larger than the owner set.
- **An order that is too large for a limit or for the cash is made smaller**, to the
  largest size that fits, to the hundredth of a contract (`fitTrade`). The live log says
  so. When that is worth less than the smallest trade, nothing is sent, and the signal
  log has the reason. A limit refuses the size in a rule and the two orders of a strategy
  that quotes both sides whole: "Size and limits" in `docs/strategies.md`.
- **A bot that trades several strategies** gives each of them its own part of the stake in
  each series: 1 is the whole stake, 0.5 is half of it, and 2 is twice as much. The
  smallest and the largest trade are for one order, so they are not multiplied. When two
  of them buy the same side of one market, one result pays or takes both. So a stake by
  the edge also counts what the others hold there and have on order: each strategy gets its
  part, and all of them together no more than one whole stake (`stakeQty`). Two strategies
  with a half each both buy. With a whole stake each, the second one gets what the first
  left.
- **For a ladder rule one market is an hour** with all of its price levels
  (`docs/strategies.md`, "Hourly levels above 98¢"). A stake by the edge then counts what
  is held and on order on any level of the hour, YES and NO each for itself (`lyingOnHour`
  in `apps/bot/src/ladder-hour.ts`). The 15-minute window that closes with the hour is
  another market with a stake of its own. The limit for the loss on one market counts each
  level by itself, whatever rule bought it.
- **New sizes and limits** apply at the bot's next look, also to a run that is
  under way. The page has four presets that fill in the form. "No limits" is what a new
  account starts with. "Steady", "Bold", and "All in" set shares of the account.
- **A run keeps the way in which it sizes.** The owner's start writes into the run how a
  stake becomes an order (`SizeChoices` in `packages/core/src/money.ts`): to the hundredth
  of a contract, by the measured edge, with the largest trade counted at the most that the
  order may pay, for no more than the book offers, with one stake for all strategies of a
  set on one market, and without what a person traded there by hand. A choice that is absent means that the run does without it. So a run that
  an older bot started goes on with its old sizes when a newer bot takes it over, and the
  status says `oldSizes` until the owner's next start. A new way to size is a new field there.
  What a field means never changes.
- **A new paper account** opens when the account value changes or when the owner asks
  to start over. The run ends, and a bot that is on goes on in the new account once
  everything the old one holds has its result. The trade record in the database stays.
- **With real money** there is no account to open. The bot reads the cash from Kalshi at
  its start and again while it runs, so money that is paid in or taken out counts at once.

**The stakes follow the measured edge.** When the bot buys, its rule expects an edge: what
the contract is worth by the rule's odds, less the price and the fee. When the market has
its result, the order has made something. The bot keeps both, and multiplies a stake by the
edge by the share that arrived (`packages/core/src/edge-track.ts`):

    share = (tests + made) / (tests + expected), between 0 and 1

- **Every order counts once**, in cents for each contract, whatever its size. In dollars the
  newest orders would outweigh all the others as soon as the account has grown.
- **Rounding does not count.** Kalshi rounds the balance against us by up to a hundredth of a
  cent for each fill. On a hundredth of a contract that is up to a cent for each contract.
  The account pays it. The measure takes the price and the fee from before rounding, because
  the edge of a contract does not depend on the size of its order.
- **A part that grows** (`grows` on a market of a set) starts at its share and reads

      share = (tests x start + made) / (tests + expected), between 0 and 1

  and the stake is multiplied by that in place of the share times the measure. So it grows to a
  whole stake while its trades bring in what the rule expects, falls to nothing while they do
  not, and fades back to where it began. With a start of 1 it is the line above. While the
  stakes do not follow the edge, it keeps its starting share. A bot without `grows` in its
  status takes a plan with the field for damaged, so the server refuses it for one. A strategy
  with several coins that grow from different shares tells of the first in its status.

- **The tests weigh as much as 1,000 orders** (`priorOrders`) that brought in all of the edge
  the rule expects. Without them a few results would decide, because one result is many
  times larger than one edge.
- **Orders fade.** After 30 days (`halfLifeDays`) an order counts half.
- **How fast it moves.** One order moves it by a few points at most. In an example with
  made-up numbers the rule expects 2¢ of a contract that costs 60¢, so the tests weigh
  $20, and one lost order takes 3 points off. When the orders of a few days make nothing on
  the whole, the stakes are at half after 1,000 of them and at a quarter after 3,000. When
  they lose as much as the rule expected them to make, the stakes are at nothing after
  1,000.
- **The bot never stops itself over it.** At a share of 0 it still buys a hundredth of a
  contract on every signal, or the smallest trade when the owner set one. Such an order counts as much as a large one, so the share comes
  back once the edge does. It also comes back with time, as the old orders fade. In a set it
  buys that hundredth also where another strategy holds the same side, unless the others used
  up the whole stake there.
- **A signal without an order counts too**, when it was a loss limit, the smallest trade, or
  the cash that kept the order from leaving: as one contract at the price the rule saw, held
  to the result. For a rule that bids first that is the price of the offer, as if nobody had
  met its bid. A signal that failed for another reason, such as an old price, does not count.
  When the stream has not shown the result of its market, the bot asks Kalshi for it, as for a
  market that it traded. A signal for which the bot has no result an hour after the close,
  and whose market nothing lists any more, is dropped, also when the bot's program was not
  running during that hour.
- **What is measured** is each strategy by itself, on paper and with real money apart, and
  only the bot's own orders. A market whose position the books took from the exchange is
  left out. Strategies that differ in their size alone share one measure.
- **The owner can turn it off**, or change the 1,000 orders and the 30 days. The bot then
  still measures. A share of the account, a sum, and a number of contracts never follow it:
  those are the sizes that the owner typed.

The size does not count for a plan that counts as proof, nor on the demo exchange. The
checksum of a counted rule names its size, so there the size in the rule trades. The
rule's size also trades while `money` is null.

**An older bot.** A bot from before there were money settings, from before a limit could
be switched off, or from before an amount could be a share of the account, takes a
document that has them for a damaged one and goes off. A bot says in its status what it
knows (`money`, `openEnds`, `shares`, `sets`, `grows`, `movesCash`, and its `engine`). For an older one the page writes
nothing it cannot read, and shows the command that brings the bot to the commit the web
app itself runs. Its form then takes sums only, and the presets fill in sums for the
account value typed there. A strategy that needs a newer engine than the bot has is not
assigned to it, and the bot is not started on one: the page says "Update the bot first",
and `docs/strategies.md` says which engine a rule needs. An older web app reads newer
documents and a newer list of commands as damaged too. So going back, put the bot back
first and the web app after it.

After the stake comes the book. An order that buys at once never asks for more contracts
than the book offers at prices that the rule still buys at, so a large stake does not walk
up the book. "Size and the book" in `docs/strategies.md` says how. A run that counts as
proof keeps the size in its rule.

A bot that reads a new account and a new start at once ends the run and does not start
another, because a start has to be newer than the end of the last run. So while a run
is on, the page starts the bot only after it has read the last command.

**Buying in turns.** A rule with `every: 60` looks once a minute, counted back from
the close, and may buy again while it holds what it bought before. With 14 to 2
minutes left there are 13 turns. The first look within five
seconds of a turn that shows a price and the odds decides it. After that the turn is
over, also when the order did not fill or the limits refused it. The reading of the index
that ends the minute comes a moment after the turn, so the odds of that first look can lack
their newest minute, which they have in every backtest. A rule with `entry.waitsForMinute`
leaves its turn open until that reading is in, one second at most, and pays for it with a
later order (`waitForMinute` in `packages/core/src/live/minute-wait.ts`). No backtest shows
which of the two makes more, only trades do. A strategy that waits is a version of its own,
because the wait is in its rule. While the price is older
than the limit, or the exchange takes no order, the bot leaves the turn open for four seconds
and tries again at every look, so a price that comes a second late still buys. An order that
was not sent bought nothing: it is none of `maxEntries`, and no pause follows it. A `cooldown` counts
from the turn that sent an order: the turns before its end are left out, and the live
log says so. One no longer than `every` changes nothing. When the other side
is bought, the exchange sets it off against what is held. The contracts of one window
mostly win or lose together. A stake by the edge counts what is held there already, so all
the turns together stake it once. With another size the limit for the loss on one market is
what caps them. Such a rule may trade wherever any other rule may: `permission` asks both for
the same. A run that starts inside a window keeps what the rule has bought of it ("What a new
run knows of a window").

`permission(control, switches, lastEndTs, now)` in `@ktrader/core` is the one
function that decides whether the bot may open positions. The page can call it
to say what a start would still need. It answers with one sentence.

### Status

The fields the page needs most. `BotStatus` in `packages/core/src/bot.ts` has all of them:

| Field                                                             | Meaning                                                                                                                      |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `heartbeatTs`                                                     | Last sign of life. Written at least every 30 seconds. Older than a minute: the bot is gone                                   |
| `state`                                                           | `off`, `starting`, `running`, `stopping`, `halted`                                                                           |
| `note`                                                            | One plain sentence: what it is doing, or why it stopped                                                                      |
| `stopReason`                                                      | Why the last run ended. Null while it runs                                                                                   |
| `problem`                                                         | Why no new position would be opened right now, although the bot may trade. Null when fine                                    |
| `revision`                                                        | The revision of the commands it has read. Behind the page's: the command has not arrived                                     |
| `turns`                                                           | Its newest decisions as numbers, bought or not. In a set each names its strategy (`leg`)                                     |
| `counts`                                                          | How often it looked and what came of it. See "The count of turns". Missing from an older bot                                 |
| `speed`                                                           | How late the numbers of its turns were. See "How fast it is". Missing from an older bot                                      |
| `learnerOutOfMemoryTs`                                            | When memory ran out for the process that learns in place of the web app. Gone once one ends well or the web app learns again |
| `clockGapMs`                                                      | How far Kalshi's clock is ahead of the computer's, in ms, below zero when it is behind. Only from 500                        |
| `pings`                                                           | How Kalshi answered its pings since it started. See "Known limits". Missing from an older bot                                |
| `lateMessages`                                                    | When Kalshi's messages last came late on any connection, the thread's longest pause and name. Not from an older bot          |
| `mode`                                                            | Where it trades: `live` for real money, `paper` or `demo`                                                                    |
| `limits`                                                          | The limits in force. See "Limits and stops"                                                                                  |
| `cash`, `atRisk`, `pnlToday`, `pnlTotal`, `feesTotal`, `drawdown` | Micro-dollars. With `limits` they give the distance to every stop                                                            |
| `money`                                                           | The money settings in force. Null when the size in the rule trades. Missing from an older bot                                |
| `worth`                                                           | Its cash, what is open at cost, and cash on its way here. Stakes and shares count from it                                    |
| `cashElsewhere`                                                   | Cash on Kalshi's other exchanges or on its way from there, which no order here can use yet                                   |
| `movesCash`                                                       | With real money: whether the bot can bring that cash here. False in a numbered subaccount                                    |
| `cashStuck`                                                       | Why it does not come now, in a sentence or two. Left out while the bot brings it                                             |
| `accounts`                                                        | Real money only: the account at Kalshi in use, those the key may use, and whether something is open                          |
| `edge`                                                            | The measured edge: what the trades made, what the rule expected, the share, and what it does, in words                       |
| `oldSizes`                                                        | True while a run goes on with the sizes of the older bot that started it. Left out otherwise                                 |
| `shares`                                                          | True for a bot that knows amounts that are shares of the account and the setting for the edge                                |
| `grows`                                                           | True for a bot that knows a part of a set that grows                                                                         |
| `paperOpenedTs`                                                   | `openedTs` of the paper account it trades with, 0 when nobody asked for one. Missing from an older bot                       |
| `prices`                                                          | Which exchange the prices come from, and when the newest one was quoted                                                      |
| `openOrders`, `positions`                                         | As the books have them                                                                                                       |
| `rule`                                                            | `{checksum, counted}` of the run. Null before the first run                                                                  |
| `strategy`                                                        | `bodyHash` of the rule of the run, which names the strategy version. Missing from an older bot                               |
| `engineSpeed`                                                     | The last whole minute of the engine: events, looks, times and load. See "Decisions at every change"                          |
| `openEnds`                                                        | True for a bot that knows limits that are off and a permission without an end                                                |
| `shift`                                                           | `{holder, startedTs, endsTs, leaseUntil}` of the process that trades                                                         |
| `signals`                                                         | `{seq, hash}`: the end of the signal log as far as it is in the store                                                        |
| `nights`                                                          | By series, for strategies that go by the nightly numbers: midnight UTC of the night in use. Null: none                       |

**Strategies that go by the nightly numbers** (`entry.numbers`). Where there is no night
yet, or nothing was learned from its odds, such a strategy has no odds: it buys nothing,
takes back the bids that wait, and still sells at its prices. A ladder rule needs the
night alone (`seriesOnNight` in `apps/bot/src/inputs.ts`). `nights` names the series with
null, and `problem` says so when no strategy of the run can buy. The others go on. When
the newest night is more than a day and a half old, the bot trades on with it, writes its
age into its log once an hour, and the server sends a message (`docs/operations.md`). Each
signal line names its night, `nightTs`, and until when the trust in its odds had learned,
`through`. A line of the usual numbers has `through` alone.

**Strategies that go by a package** (`entry.numbers` is `"package"`). Their odds come from a
package of contract types (`packages/contracts/README.md`), which the setting
`CONTRACT_PACKAGES` names. `entry.modelVersion` is the version of the model that the strategy
was made for. It needs engine 11, so an older bot refuses the strategy.

- **Series that only such a strategy can trade** are those of an underlying that no code here prices
  (`PACKAGE_SERIES` in `packages/kalshi/src/coins.ts`): Kalshi's 15-minute currency pairs. A paper bot can be
  given them. The bot reads no last hours of them and asks for no index on Kalshi's channel, and it opens
  nothing there while its desk has no price of the underlying, or one older than 63 seconds. The price comes from
  Kalshi's charts once a minute, from the first look of such a strategy on (`docs/bot-private-package.md`).
- **Where the package runs.** In a process of its own, one for the whole bot, whatever the number of bots
  (`package-odds-main.ts` in `apps/bot/src`). So a package that runs out of memory takes no bot with it. The
  first question starts it. A bot in which no strategy goes by a package starts no such process, loads nothing
  and asks nobody.
- **A thread that trades never waits for it.** It asks over a channel at most every 200 ms for each
  contract and uses the last answer, which may be 2 seconds old at most (`package-odds.ts`). So a
  model may work for seconds: meanwhile there are no odds for those contracts, and all else goes on.
- **Without odds** such a strategy buys nothing, takes back the bids that wait, and still sells
  at its prices. The log says why once an hour, and `problem` does when no strategy of the run can
  buy. That is so at once when the package is not installed, cannot be loaded, fails or has another
  version of the model, and after 10 seconds when no answer comes or the model has no odds.
  The model's own reason is passed on.
- **It mends itself.** A model that failed is made anew after a minute. A process that ended, or that
  was ended because it gave no answer for a minute, is started again a minute after its last start
  at the earliest. The pause doubles with each failure in a row, up to 15 minutes. The log says each reason
  once an hour (`package-process.ts`).
- **A turn waits for its minute.** At a turn on the whole minute the last answer is about the minute
  before. So the turn waits up to 4 seconds until the odds have a reading from the end of its minute, whether the
  rule has `waitsForMinute` or not.
- **What the package gets**: the contract, its prices and every reading of the index, in order, also those of
  hours without a question. A model that is made anew hears them again. The seconds of an underlying that is no coin
  come from Kalshi's charts (`underlying-seconds.ts`), and only while such a strategy asks. What it cannot hear, such
  as saved state, is its memory: one more process makes and keeps it, once a model wants one (`package-keeper.ts`,
  `docs/bot-private-package.md`). The one with the odds gets the setting with the names of the packages and no key
  of the bot.
- **Cost.** With the sample: 50 MB and 0.15 seconds of a processor at the start, then about 0.15 ms
  from a question to its answer. The heap may grow to 256 MB. Its process has the low priority of
  paper bots and is the first to go when memory runs out.
- **No test on past days** has such odds, so a backtest refuses the strategy and says so.

**The count of turns.** `counts` (`packages/core/src/records/turn-counts.ts`) has one
number for each thing that can come of a turn: bought, or the reason why not. A ladder
rule has one turn each minute for all levels of its hour together, and an hour in which it
bought is one market. The reasons are the answers of the rule engine and of the limits,
not a second judgement. It also counts orders by how they ended, and markets in which
something was bought. There is a count for today in New York, for the last 24 hours, for
the run, and for each of the 12 newest windows. The last 24 hours are the hour under way
and the 23 before it. A turn that comes while the bot is off, starting or only closing
counts as `off`, as long as its process runs. The counts are part of the books, so a
restart goes on with them. A new run starts its own count.

| Name                               | Counts                                                                           |
| ---------------------------------- | -------------------------------------------------------------------------------- |
| `bought`                           | Turns whose order went out                                                       |
| `fair`, `small_edge`               | No side is worth more than it costs, or not by as much as the rule needs         |
| `large_edge`                       | The better side has more edge than the rule buys (`entry.maxEdge`)               |
| `most_buys`                        | The rule has bought as often as it may in this market                            |
| `no_odds`, `no_price`, `old_price` | What the rule needs was missing or too old, and it could have bought             |
| `no_strike`                        | A ladder rule did not know the levels around the strike of the 15-minute window  |
| `open_order`                       | An earlier order in this market was still open                                   |
| `not_seen`                         | The bot did not get to look in the first five seconds of the turn                |
| `limit`                            | The rule wanted an order, and a limit stood in the way                           |
| `exchange`                         | No order could go to the exchange at that moment                                 |
| `ordered`, `not_sent`              | Orders that were decided, and those given up before they left                    |
| `filled`, `partly`, `unfilled`     | How the orders that left ended                                                   |
| `too_late`, `rejected`             | Orders that arrived after their time was over, or that the exchange turned down  |
| `lost_to_saves`                    | Of `too_late` and `not_sent`, those lost because saving was slow or failed       |
| `markets`                          | Markets with at least one order that filled. This is what the page calls a trade |

`halted` means the bot opens nothing new until something changes. After a limit for the
run, that is a new start by the owner. After the loss limit of the day, it is the next day.
With saved books that cannot be read, somebody has to look at them. The page calls it
"Stopped itself", so it is never the state of a bot that only waits. When other books were
asked for, the state is `starting` until everything the old ones hold has its result. After
books that do not match the exchange, an order without an answer, a stop by the exchange or a
signal log that was changed, it is `starting` too: the bot reads the exchange again and goes
on by itself. See "After an error".

## Permission, runs and the frozen rule

A run starts when the bot is enabled, has a strategy, and holds a permission that is in
force: `armedUntil` is null or ahead, `armedTs` is not in the future, and the permission is
newer than the end of the last run. The start on the Bot page gives it, and it lasts until
the owner stops the bot. An older bot knows no permission without an end and gets 31 days.

A run that ended at one of the owner's loss limits is never taken up again by the
permission it ended under. The owner starts the bot again. When the owner's own change
ended it, such as another strategy or a new paper account, the bot starts the next run by
itself. It does the same after an end over something it could not know, once its books and
the exchange agree again. See "After an error".

**A run that counts.** A plan with `counted: true` carries the checksum of the
rule that was frozen (`ruleChecksum(rule)`, for example
`r1-0847eec978deb71d3b1611a67156` for learned odds in every minute and
`r1-1b6d588ca912fe0f84f8644cd82d` for `learned-odds` once a window). The checksum names what
the rule decides as this version of the code trades it: the rule is run on 240
made-up markets and its answers are hashed. The bot refuses to start a counted
run when the plan's checksum differs from the one its own code computes, and it
ends a run when the plan's rule changes under it. So a result that counts was
made by the rule that was frozen, and by nothing else. The checksum is in the
`run` line of the signal log and in `status.rule`.

**What a run froze.** Every run, counted or not, keeps the names that the bot's code gave to
its rule at the start, and so does each strategy of a run that trades several: `ruleChecksum`
(r1-), `behaviourChecksum` (r2-), and for a rule that `needsTenths` also `tenthsChecksum`
(r3-). The markets behind the first two stand at whole cents from 2 to 98, so they say nothing
about a rule that only buys above 98¢ or below 2¢. A bot whose code gives another name than
the frozen one manages what the run holds and opens nothing new until the owner starts it
again. `checksumLike` makes each name in the way of the frozen one. So a name of one kind
never changes: another way to look at a rule is another kind, in a field of its own, which an
older bot reads past.

### The paper run

The Bot page can start one long run on paper that is judged again and again and has no
end of its own. The plan, the money and the limits are in
`packages/core/src/go-live/paper-run.ts`. The lines and the counting are in
`paper-record.ts` beside it.

|           |                                                                         |
| --------- | ----------------------------------------------------------------------- |
| Rule      | Learned odds in every minute, 100 contracts an order, a run that counts |
| Account   | A new paper account with $10,000                                        |
| Verdicts  | After 1,000, 2,500 and 5,000 orders, then after every 5,000             |
| Passes    | With more than 1.00¢ a contract after fees                              |
| Deep fall | $3,609 below its best point. Written down once as a verdict of its own  |

- **No verdict ends the run.** A later one can show that an earlier one was wrong. That
  is how the owner learns how many orders and days a strategy needs.
- **A verdict is written once and never worked out again.** It holds the orders, the
  contracts, the days, the profit a contract with its margin, the largest fall and the
  lines it went by. It also has the orders after the last verdict by orders by
  themselves. A deep fall between the two starts no new count.
- **Whole markets count, once they have their result.** All orders of one market win or
  lose together. So a verdict comes with the first market that reaches its number. An
  order that bought nothing does not count.
- **The margin goes by days**, because trades of one day are not independent.
- **No loss ends the run or refuses an order.** Once the cash of the account does not pay
  for 100 contracts, the bot buys as many as it does pay for. The limit for one market is
  $1,300, which fits 13 buys of 100 contracts at any price.
- **Starting and ending.** "Start the bot" with "The paper run" opens its account and
  starts the bot in one step. After a stop, the same choice lets the run go on. The run
  ends when the bot is started on its strategy, or when another strategy is assigned.
  Both open a normal paper account, and the page asks first.
- **Its books go on** over every stop, start and new version of the bot. They are in the
  bot's state as `paperRecord`, and the status has a summary.
- **After its end** the count and the verdicts stay, in the state and in the status as
  `endedPaperRuns`: the newest ten runs that had a result. The page has them under
  History. An older bot forgets them, and the page says so before it ends a run.
- **A run with older lines** still has a limit for its fall. It is not counted. The next
  start of the paper run begins a new one in its place.
- **While it is on**, the page changes neither the limits nor the trading settings.
- **An older bot** cannot count the run. So the page starts it only with a bot that
  reports `paperRecord`, and shows the command that updates it.

## The Bots page

`/bots` lists every bot in use, those with real money first: how it is, what it trades, its
share of the capital or its paper account, and what its newest run made. Beside the profit
stands how many trades the run found against how many the tests expect (`1.47×`, 44 of 30) and
whether its profit is better or worse than tested. Here a bot is made ("New bot") and the
capital is shared out ("Change shares"). The form for a bot with real money offers only
contract types that no other bot has (`taken` in `GET /api/bots`). Beside "Paper" stands how many
strategy versions have no paper bot, with a button that makes and starts them (`toMake`). Bots that were put away
stand below, with their runs.

## The Bot page

The page is about one bot, and its name is the heading. The menu beside it picks another one.
The status stays at the top. Below it one of four tabs is open. The address keeps the bot, the
tab and the run (`?bot=b0a9z1&tab=history`, `?side=paper` for the first paper bot), and
changing the bot keeps the tab.

| Tab             | Holds                                                                                                                                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Profit and loss | One run, the newest unless another is chosen: what it made, that against the tests, every trade, each strategy of a run with several, and the list of runs                                               |
| Now             | What is open now, then every contract type that it trades with what it does there                                                                                                                        |
| History         | What is over in all runs: a report of chosen days, the trade record, the paper runs that ended, profit, looks and buys, how fast it is, orders, the signal log, the live log, commands                   |
| Settings        | What the owner decides: its name, the paper run, the account at Kalshi, the trading settings with the next trade they make, the measured edge, which strategies it has, how far each stop is, the limits |

The page is about what the bot does. What a strategy is, how good it is and in which runs it took
part is on the page of that version (`docs/strategies.md`, "One version"), and a contract type has
a page of its own.

**Whether a run does what the tests found** (`AgainstTests` in
`apps/web/components/against-tests.tsx`) stands right below its profit: the trades it found for
each one that the tests would have found, the profit over or under what the tests made on as many
contracts, what one contract made, and the edge when it bought. "What a run made" above says how
they are worked out. With too few trades to tell luck from a difference it says how many it
takes, and without a test on that series it says that there is nothing to compare.

**Every trade is a line** (`RunTrades` in `apps/web/components/bot/run-trades.tsx`): what was
bought, what the coin cost then and how far that was from the strike, what was sold or that it
was held to the close and how that ended, the edge at the trade, the fees and the profit. The
coin's price is `index` of the signal line of each buy, averaged by the contracts of each order.
The strike of a market that ended comes from the `outcomes` table and the level of an hourly
contract from its ticker, so a 15-minute trade that is still open has a price and no distance
there.

**What is open is a table of positions** (`PositionTable` in
`apps/web/components/bot/position-table.tsx`, on the Now tab), one row for each contract that
the bot holds:

| Column              | Says                                                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Position            | The contracts and the side, the contract, and when it closes                                                                            |
| Paid                | The average price of a contract and the cost in all                                                                                     |
| If sold now         | The profit after fees at the bid of the side that is held, and that bid                                                                 |
| Up or yes           | The bid and the ask of that side, each with the contracts that wait in Kalshi's order book and at how many prices                       |
| Down or no          | The same for the other side. A bid for NO is an offer of YES at 100¢ minus its price, so the two are one book seen from both ends       |
| At the close        | The profit if the side that is held wins, and the loss if the other one does                                                            |
| Coin                | What the coin costs now, and what it cost when the bot bought                                                                           |
| Strike and distance | The strike, and the coin's price minus the strike now and at the buy, in dollars and percent, with the side that wins if it stays there |

With room it is a table with one heading row. On a phone each row is a block whose cells carry
their label. The numbers come from two places, joined by `positionRows` in
`apps/web/app/bot/position-rows.ts`:

- **This browser** reads the prices of Bitcoin's current 15-minute contract by itself, many times
  a second. Where it does, its bid and ask stand in the row, and the worth that `holdingOf` in
  `apps/web/app/bot/live.ts` worked out from them.
- **The server** reads every contract that the bot holds (`readPositionMarks` in
  `apps/web/app/api/bot/marks.ts`, `GET /api/bot/marks`, `bot_positions` for an agent): Kalshi's
  public order books and market descriptions, and Kraken's last trade of each coin. The Desk asks
  for it every 3 seconds, and only while the Now tab shows a bot that holds something
  (`useMarks`). The server asks Kalshi and Kraken once for all who ask within 1.5 seconds, and
  reads the signal log for the buys only when the holdings have changed. Where a source does
  not answer, its cells say that the number is missing and a line below the table says why.

The numbers are worked out in `packages/core/src/records/position-marks.ts`: `bothSides` turns a
book into the two sides, `strikeGap` is the distance to the strike, and `entrySeen` is the coin's
price at the buys. A browser test reads made-up markets (`mark-samples.ts`), so it never asks
Kalshi.

**A row opens to every decision.** The row that is open is the strategy that the call and the
decisions in it are about (`LiveViewProvider` in `components/bot/live-view.tsx`). This browser
reads the prices of Bitcoin's 15-minute windows alone. For every other contract type the row
shows the numbers that the bot saw at its last turn, with their time (`partsNow` in
`apps/web/app/bot/live.ts`).

**A ladder rule has an hour there in place of a contract** (`windowOf` in the same file): its
last quarter, with a box for every look. Each box names the level that was the best one at
that look. The numbers of the row are about the level that the bot bought, and before a buy
about the one that it looked at last.

**Two answers stand side by side in an open row.** The big words follow the
bot's rule on the prices that this browser reads, a few times a second
(`readingNow` in `packages/core/src/sim/turn-reading.ts`). They say "Buy" only
while the rule buys and the price is no older than two seconds. The sentence below
them is what the bot itself decided. The two can differ: the bot decides once a
minute, on its own prices and inside its limits.

**The bot's decisions** come from two places, joined by `decisionsOf` in
`packages/core/src/records/decisions.ts`. `status.turns` has each of the last
turns as numbers, with the reason where nothing was bought. The signal log has
the buys and what was filled. Two strategies of a set can decide on the same contract at the
same moment, so both sources name the strategy, and each strategy keeps its last turns
whatever the others decide (`withTurn` in `packages/core/src/bot.ts`). A bot from before
`status.turns` tells only what it buys, and the page then shows the command that updates it.

**Looks and buys** answers why the bot trades or does not, from `status.counts`: how many
looks it took, how many bought, what became of the orders, and every reason with its
number. Orders and trades have their own numbers there, because 13 orders in one market are
one trade. An agent reads the same from `bot_status`, also for each strategy
(`whyNothingWasBoughtInTheRun`).

A look that nobody decided gets its reason from `whyUndecided`
(`packages/core/src/sim/turn-words.ts`). What keeps the rule itself from buying goes first:
the time, the news, the hours, the purchases it may make, the gap between the prices, and a
price at which no odds would make it buy. With everything there it would have bought
nothing either.

What is left is a **lost look**: some odds would have made the tested rule buy, and something
that the bot needed was missing. `isLostLook` (`packages/core/src/records/turn-counts.ts`)
says which reasons those are: `no_odds`, `no_strike`, `no_price`, `old_price`, `open_order`,
`not_seen` and `exchange`. `bot_status` marks each with `lostLook`. A bot that buys less often
than its rule was tested shows up there. Every other reason is the rule itself, or the
owner's money and limits. The bot counts and the web app marks, so a bot that was built before
`isLostLook` still has looks among them at a price that its rule never buys.

A price that is too old tells nothing about the rule, so that look counts as lost, whatever the
odds are. In the last second of a turn the rule does go by the old price, or by the other
strikes of an hour in which one has no new price. When it buys nothing then, nobody has decided
the look: it counts as `old_price` and stands in the log as a missed turn (`TurnTracer.look` in
`apps/bot/src/turn-trace.ts`).

**How fast it is** shows how late the bot's numbers were when it decided, from
`status.speed` (`packages/core/src/records/speed.ts`). Each row has the middle and the
slowest tenth of the last 24 hours, and one sentence names the slowest step.

| Name                                   | Measures                                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `index`                                | How far the index was behind the price. `indexDelayMs` of a decision, with one that was ahead counted as zero |
| `minute`                               | How old the newest minute in the forecast was. `minuteAgeMs` of a decision                                    |
| `decided`, `saved`, `sent`, `answered` | The steps of an order, each from the end of the one before. A step that was not measured has no row           |
| `tick`                                 | The whole way: from the second that the index reading in the odds describes until the order left              |
| `heard`                                | The bot's own part of that way: from when it heard the reading                                                |
| `waited`                               | How long the order waited for its saves: the books, then the signal log. Also of one that came too late       |

`indexDelayMs` is the moment up to which the bot knows the contract's price to be right,
less the time of the newest index reading in the odds. Both are put on the bot's clock by
the same comparison with Kalshi, so an error of that clock drops out. It is below zero when
the index is ahead. `minuteAgeMs` goes from the end of the newest minute in the forecast to
that reading. A turn comes right after a minute has ended, so near 0 seconds this minute is
in the forecast, and near 59 seconds it is missing.

Both are taken at the look that decides. They stand in the `signal` line of the log and in
each of `status.turns`. The counts have every turn that was decided, bought or not. A rule
without turns looks all the time, so only its looks that send an order are counted. A strategy of several is counted for itself. The counts are part of the
books, so a restart goes on with them. The server's health file has them too
(docs/bot-on-aws.md).

**Slow saves.** An order lives three to four seconds, and it leaves only once the books and the
signal log are saved. On the server they are safe on its own disk first, so storage that is slow for a
moment costs no order there. Storage that is away for 25 seconds or more can: once less than 35 seconds
of the lease that it confirmed are left, every save waits for it (`packages/db/src/journal-store.ts`),
and a request to it ends after 10 seconds. Where saves take that long or fail, the bot buys nothing. So
it counts as `lost_to_saves`:

- an order that came too late, when the saves took more than half of its time (`too_late`). The time of the
  decision itself, and of a thread that stood still before the save, does not count as saving. A thread that
  stands still in the middle of a save looks like a slow one: `thread_paused` in the live log tells;
- one that was given up because the signal log could not be written (`not_sent`);
- one whose books could not be saved until its time was over. It is in no books, so it is counted at the
  first look whose books are saved again: as `bought`, `ordered` and `not_sent`. A process that ends before that
  counts none of them.

A turn that passes while a look still waits for its save is `not_seen` and no lost order: nobody knows whether it
would have bought. `parity-trouble.test.ts` pins what storage that is slow or away costs, with a journal and without.

The row "All saving" (`waited`) has how long orders waited for both saves together, where "Writes" has the
books alone. The page says how many orders were lost in the last 24 hours, and that saving is slow once one
in ten orders waited a second or more for both. The live log says it once an hour
(`order_lost_to_saves`), and `trouble` of `bot_status` has both. The bot's server sends one mail a day for each bot with real money and for the main paper bot (`packages/live/src/jobs/saves-news.ts`).

**From the index to each order.** The `order` line of the signal log, which says that the order of
a signal is over, has `times` (`OrderLineTimes`): the second of the index reading in the odds,
when the bot heard it, when the order left and when the exchange first said something of it.
`OrderTimes` (`apps/bot/src/order-times.ts`) takes them and nothing waits for it. What nobody can
tell is left out: the index of a rule without odds, the answer to an order that the exchange never
spoke of, all of it for an order that the gateway turned down itself (`OrderGateway.reachOf`) or that
was over only after a restart. `bot_delays` gives the middle and the slowest tenth of each day
(`packages/core/src/records/order-delay.ts`), and `bot_history` the milliseconds of each order.
`heard` is what the bot can make shorter. The rest of `tick` is the age of a reading when it
arrives, and a rule that decides at the end of a minute goes by the newest one that is there.

**How fast it would react to an exchange.** `reaction` of `bot_delays` is the time from hearing a
price of Kraken or Bitstamp until Kalshi took in an order that such a price would cause: the
middle, the slowest tenth, the parts, and `not enough yet` below 20 samples or 20 orders. No rule
starts from such a price, so nothing shows the whole way, and no order is made up for it.
`packages/core/src/records/reaction.ts` joins two halves that are measured where they happen, and
says what is not in it.

- _Until a look_: every 37 seconds one real price is timed until a look of the bot would have
  begun, had it called for one (`LookLoop.wouldLook`), and how late the thread was just before
  (`apps/bot/src/frame-times.ts`). No look is started or moved. The samples go along with the
  turns in `turns/<hour>.json`, so they cost no save of their own, and only while a run is on.
- _From the look to Kalshi_: `lookTs` and `exchangeTs` in the `times` of each `order` line.
  `exchangeTs` is `ts_ms` of Kalshi's answer, the moment at which its matching engine took the
  order in, or what its stream says while the answer is still out. Sales are left out: they do
  not wait for the log. On paper no exchange takes anything in, so only a bot with real money
  gets the whole number.
- _Limits_: `atLeast` and `atMost` hold however slow looks and slow orders go together, and
  whatever the clocks say, because they go by when the order left and when its answer was here.

**The clocks.** The bot goes by Kalshi's time (`apps/bot/src/clock.ts`), and each sample notes how
far that was from the server's clock. How far a server's clock is from the true time nobody in the
container can ask. `chronyc tracking` says it in a shell on the server itself, for the bot's server
and for each recorder alike: `System time` is the error now, `Root dispersion` plus half of
`Root delay` the most that it can be.

`engine` of `bot_delays` is how fast the bot runs now, for every rule: "Decisions at every change".

An agent reads the steps with `bot_status` and `timings`: every step of the last 24 hours, and for
each of `status.turns` the age of the price, how far the index was behind it, and their sum,
the age of the index. `bot_history` has the same beside each signal, with the price it saw
(`apps/web/server/capabilities/timings.ts`). `older` leads to older orders of
the run and `olderLine` to older lines of the log, until both are null.

**Prices of another contract are never mixed in.** Practice prices carry another
ticker, so on `?practice` an open row says that it has no live prices.

**The alert** is a choice of this device (`botAlerts` in the settings). It plays a
sound at every new buy of the bot that the page shows, and shows a notification while the owner looks
elsewhere. A buy is known by its strategy, contract and turn (`createBuyWatch`), so two strategies that buy
one contract in the same minute are two alerts. The page has to stay open. `apps/web/worker/beat.worker.ts` keeps it asking
while it is hidden, because a browser slows down the timers of a hidden page.

**The owner's own price** is a note beside the bot's trade. The form is in the open row
once the bot has bought, and the list of newest trades compares the two. Nothing
is sent to an exchange.

## The trade record

The Bot page shows wins, losses, streaks, money traded and what became of the
orders, for every run in the bot's mode or for the newest one. One trade is one
contract market, however many orders and runs went into it. The database adds up
the fills of each strategy of a run on each market (`listLegTallies`) and joins the
result from the journal. `packages/core/src/records/bot-trades.ts` works out every
figure from that, after fees. A trade without a result counts as waiting and is in no other
figure. What a market paid that was settled between yes and no is not in the journal,
which scores odds against the side that was right. The minute job notes it in
`journal-payouts.json`, and it goes into the table `market_payouts` with the next copy
of the journal (`packages/db/src/payouts.ts`). The record reads both, so it is right
before migration `0011_market_payouts` is applied and after it. An update of the backend applies
migrations, a merge alone does not: `packages/db/scripts/README.md`. The break-even win rate is the share of trades that has to win for wins and
losses of the average size to cancel out. Every line is read, one for each strategy of a run on each market.

**Over a period.** `bot_report` says what a bot's trades made between two days, over all its runs:
the sums, each day, each strategy on each series, YES against NO, and the largest fall from a high
(`packages/core/src/records/period.ts`, `apps/web/app/api/bot/period.ts`). A trade counts on the New
York day of its last fill, and a market has one day also when it was bought on two, so the parts add
up to the whole. Without days its sums are those of the record.
The History tab shows the same report (`components/bot/period-report.tsx`, `GET /api/bot/report`) for the
last 7 or 30 days, all trades, or two days of one's own. Both read `readPeriodReport`, so for the same days
and contracts they say the same. The choice stands in the address: `days=30`, `days=all` or
`days=2026-12-01_2026-12-30`, and `class`, `asset` and `kind`.

**What it caught of a day, and why it missed the rest** (`bot_capture`,
`packages/core/src/capture`, `packages/live/src/capture`, `apps/web/app/api/bot/capture.ts`). The
capture ledger of one UTC day of closes, worked out each time it is asked. It only reads, and it is
no limit and no gate.

- _Growth_: the sum, over the results of the day, of the log of 1 + what the bot's own orders on that
  result made / what the account was worth before them (`growth.ts`), beside the goal of 0.486. Money
  paid in or taken out changes the next stake and not this. The worth stands on each `signal` line
  (`worth`). A result without one is counted and never guessed.
- _Signals_: `startMarket` replays the saved minute bars for each published strategy, and each order
  that opens a position is a signal, at one contract and after fees. What the bot wrote down and the
  bars did not show counts too. Each signal is taken or has one cause. `causes.ts` maps every outcome of a turn
  to a cause, and a new outcome does not compile until it is there. Of a bid and the order for the rest the last one
  that left says why, and an order that was turned down goes by that (`causeOfLine`).
- _Too slow_: the price was too old, the order came when the offer was gone or its own time was over, or the bot did
  not get it out in time. `orderDelays` has the middle and the slowest tenth of these orders beside those of each
  order that bought, from the same `times` as `bot_delays`. An order that never left has no times and is in
  neither. Where both took as long, the seconds alone do not explain the miss.
- _Turns_: the signal log has only the turns that wanted an order, so the bot keeps the rest in
  `turns/<hour>.json` (`apps/bot/src/turn-log.ts`), about once a minute, and no trade waits for it. For
  a bot from before that, a signal that is not in its log is `filtered_out` and counted in `assumed`.
  What each turn was decided by is in "Notes for studies".
- _A strategy without turns_ decides at every look, so the bot counts none. The ledger goes by the first look of each
  minute, which is in the notes for studies (`capture/looks.ts`, `readStudyTurns`). A replay of bars a minute shows a
  signal at that same moment. Where the rule still wanted to buy, the last refusal in the log says why, because the same
  refusal is written down once. An order on that market ends it: after one the bot writes the refusal again. `assumed` is left
  for what was before the first look, for a day on which the bot lost notes, and for refusals with different causes, of which nobody knows which one held.
- _Totals_ count one side of one contract in one minute once, however many versions wanted it: taken
  when one took it, and otherwise missed for the cause that is nearest to a trade. `parts` has each strategy
  on each series by itself, so the parts add up to more than the totals.
- _Coverage_ is of the saved series that are not sealed. A market counts as priced when a published strategy that goes by
  our odds was replayed on it and results had tested those odds when it opened: 14 days of them, so that the trust in
  the odds says something (`isTested`, `learning/trust.ts`). The fixed and the nightly numbers are tested apart.
  Tested says nothing about who was right. `untested` has the markets whose odds nobody had tested. A series that lacks its data
  is named and is in no sum.
- _Strategies that bars a minute cannot answer_ (`savedDaysProblem`) are in the ledger with what the bot wrote down of
  them, and `notReplayed` says why there is no more. What they missed unseen is unknown, so it is in no sum. The recorded hours can answer
  them once they are read. `parts` marks each strategy and series of that kind (`isReplayed`).
- _Seals_: the ledger asks the app's seal (`packages/live/src/jobs/seal.ts`) for the one who asks, and has
  no list of its own. Of a sealed day it shows the bot's own trades alone and reads nothing. Bitcoin's hourly
  levels are open. Of a series of no coin that ktrader follows, such as the currencies under a running
  test, only the name is told.
- _Prices_ are those of the bars. `apps/recorder/src/offers.ts` gives the best offer in the recorded book at the moment an
  order arrives (`CaptureRequest.offerAt`). Nothing calls it yet: a recorded hour is sealed for 28
  days, and the web app may not import an app.

Decided on 31 December 2026 by the agent that built it, no ADR number: cloud session. Totals count a signal once. The bot keeps every turn, and the
worth of the account on every signal. Decided on 1 January 2027 by the session that leads the program, no
ADR number: cloud session: the seal on Bitcoin is on its 15-minute and 5-minute windows, and its hourly levels are open.

**A look at some days** (`bot_review`, `bot-look.ts`, `bot-pairs.ts` and `luck.ts` in `packages/core/src/records`,
`apps/web/app/api/bot/look.ts`) holds what a bot traded against the prices it saw, its tests and luck.
The days are in UTC, by the close of the contracts: a week unless asked otherwise. It only reads, and it
is no gate and stops nothing. The signs of the watch ring (`docs/shepherd.md`), this tells the size.

- _Growth_ is the capture ledger's (`growthOf`), for a day that the bot was on, and for a whole day at least.
- _Luck_: the contracts are thrown again as if each was worth what it cost with its fees, and luck is the
  share of the throws that grow the account as much. It is never zero. Eleven favorites at 99¢ that all won are
  luck nine times in ten. Doubts about a price go to luck. Contracts held at the same time are thrown on one throw and
  on one each, and what was sold early as if held and with a fair chance of the price of its sale: the largest luck counts,
  because for cheap sides one way alone is far too small. Three things do not, so the truth can be higher (`luck.ts`): the fills of a bot on paper are assumed,
  contracts that were never held at the same time are thrown apart, and it is about one bot and one span. The best of
  several bots or weeks is as good by luck more often.
- _Averages_ are for one contract, and a New York day is one observation. Days of very different size count as
  fewer (`marginOf` in `learning/margins.ts`), so a look at one day has no margin. Each stands there for all orders, for those
  from 70¢ up, and for each strategy. One in twenty margins misses the truth, and a look at many bots has many.
- _The price after a signal_ is not told of what `jobs/seal.ts` keeps from the one who asks, nor of a series of no
  coin. Those series are named. `priceAfter` counts what each price rests on, and `gain3mBothSides` leaves out those whose empty
  side was filled in. Who buys late has few prices: the market has closed by then.
- _Real money against paper_ (`against`, `bot-pairs.ts`): the same strategy on the same side of the same contract, by the
  price without the fee. Each pair counts the same. The gate for real money is 0.3¢ (`REAL_OVER_PAPER`). "Above" needs 30
  pairs. "Within" needs 100 at 30 moments on 5 days, because the rare dear pair decides it (`WITHIN_PAIRS`). It is about the prices
  of trades that both made. Two orders that wait at one limit cost the same whenever both fill, so the
  fees, who waited, and what each made alone stand beside it.
- _One pace against another_ (`windows`, `windowByWindow` for an agent, `paired.ts`): there when one of the two trades a
  rule with a pace of its own. The unit is the window that both watched, one without a trade is zero, and what closes in
  the same quarter of an hour is one observation. It gives what the fast one made more after fees, with its margin, the
  least that it is with 95% certainty, and the chance that luck alone does as well, beside each bot's orders, fills, price, fees and
  largest fall. It gives no verdict: the bar and the number of windows stand in the experiment, and it is read at the end.

**One kind of contract, or several.** `class`, `asset` and `kind` in `GET /api/bot/history` choose
contracts (`packages/kalshi/src/contract-choice.ts`), and `bot_history` and `bot_status` take the
same. Orders, record, curve, signals and noted prices are then about those contracts alone,
and `record.every` has the sums of all beside them. `orders.runs` is always about whole runs, with
the profit and fees that the bot booked for all their contracts. What the chosen ones made in each
run is in `record.runs`. `record.all.parts` has a row for each strategy
on each series (`packages/core/src/strategy/traded-parts.ts`). They add up to the whole: what no
strategy or no list explains has a row too. The bot writes its profit curve down for all contracts
together, so the curve of a choice is made of its results (`listLegTallies` of that run and
`records/profit-curve.ts`), and an open position is in it only once its market has ended. The signals of a choice are those among the
lines of one page of the log, so a page can be short or empty while `olderLine` leads to older ones.
On the Bot page one bar chooses, and the choice stands in the address. It narrows the "Profit and
loss" tab (`GET /api/bots/run` takes the same three, and `run.every` has the sums of the run's
contracts all together) and the History tab. "Now" and the settings are never narrowed: nor is the
alert of a buy, which reads `log.orderLines`, the lines about an order of every contract. The signs of
the watch under "Profit and loss" are about every strategy too. The agent
narrows a run the same way with `bot_ledger`. A run without a strategy for the chosen contracts has
`against: "no_strategy"` and no months. "Strategies and contracts" in the trade record is the table of `record.all.parts`.

**Checked against Kalshi.** A job of the web app compares every finished day with Kalshi
("The books job" in `docs/jobs.md`): with real money the orders, fees, payouts and cash of the
account, on paper the results that the trade record goes by, and for both what each run made.
The days are about all bots with real money together, or all on paper. The cash is that of the
bot itself: its part of the account when it shares that. Then only the difference is named, and
otherwise all predictions cash of the account as one amount.
The panel says when that was last done and up to which day both sides agree, and lists both
sides of every difference of the last 30 days. `bot_history` says the same to an agent, and a
report of results quotes it. A difference changes nothing in the books and does not stop a bot.
The server of the bots mails each one once.

**Deleting a run.** A run that has ended can be deleted in the list of runs on the first
tab, for example when a mistake in the code or an empty account made its numbers wrong. It goes whole: the run, its orders, its fills
and its profit curve, and nothing counts it any more. A run on paper that was cut off without an end can go too.
A run with real money or on the demo exchange can go only once it has ended (the owner's decision of
31 December 2026, in place of "never" of the day before): Kalshi keeps its own record of every order,
and the daily comparison with Kalshi reads the orders of a deleted run like trades made by hand.
Nobody can delete or change a part of a run. The database holds
to that by itself, whoever asks (`packages/db/migrations/0012_deleted_runs.sql` and `0014_delete_ended_exchange_runs.sql`):

- A row in `deleted_runs` is the delete. It takes the run with it in one step, and it never
  goes away.
- What a bot still sends for the run is taken and dropped, so a bot of any version goes on
  and the run does not come back.
- A fill and a point of the profit curve cannot be changed. The bot moves an order and the
  sums of its run on while they last. No page and no capability does.

The lines of the run stay in the signal log, because its chain proves the other runs as
well. `withoutRuns` in `packages/db/src/deleted-runs.ts` leaves them out. Whatever shows the
log, counts it or trains on it has to go through that. An entry of `endedPaperRuns` counts all
runs of one paper account together, so it goes as a whole with any of them (`withoutDeleted`).
The count of an account that is still open keeps a run that was deleted. "Start over" gives
the bot a new account. The bot's own documents, such as its account and its live log, are its
memory and no record of runs.

The measured edge, which sizes the stakes ("Money and trade size"), drops the run all the
same: every tally keeps what each run added to it (`apps/bot/src/edge.ts`). The bot
reads which runs were deleted whenever it saves its history, which it does at the start of a
run and then at least every 15 minutes while the run is on. What an older version of the bot
summed without the run stays in the tally and fades.

## Limits and stops

Every order passes `checkOrder` of `packages/core/src/risk` before it is saved. The
limits are `control.limits`, which the owner sets on the Bot page. There are no others: the
code and the environment hold no ceiling of their own. Each limit can be switched off,
which is null in the document. A loss limit can also be a share of the account: see "Money
and trade size".

| Limit                                                    | On paper at first | With real money at first |
| -------------------------------------------------------- | ----------------- | ------------------------ |
| Contracts in one order                                   | off               | off                      |
| Loss on one market, and on everything that is open       | off               | off                      |
| Loss in one day (New York time)                          | off               | off                      |
| Loss of the run, and fall from the best point            | off               | off                      |
| Orders in a minute, and orders that are open at one time | off               | off                      |
| Age of the price, and time left before the close         | 5 seconds each    | 5 seconds each           |

The first start writes these (`PAPER_LIMITS`, `REAL_LIMITS`). What is on at first is about
sound orders and not about money: how old a price may be, and how close to the close the
bot still buys.

`checkOrder` counts orders that wait and orders whose fate is unknown at their full size.
It counts the most that an order can lose: the price that the order names, the fee that the
market charges, and room for rounding. That room is a hundredth of a cent for each hundredth
of a contract, and one cent at most. An order never leaves when the cash does not cover
that, whatever the limits say.

**When Kalshi raises a fee**, the bot goes on buying. It reads the fee with the list of
markets: a new one counts at once for a single event, and within 15 minutes for a whole
series. From then on the edge, the stake, the cash, and the limits all count with it. The
stakes get smaller, because a higher fee leaves less edge. The bot refuses only a market
with a flat fee, because what it reads of a market does not say how high that fee is.

A refused order is not sent. The signal is still written to the log, once per
market, side and reason, with `order: null` and the reason in `refused`. A rule
that buys in turns decides anew in each turn, so there it is once per turn.

A sale of what is held that is refused, or that nobody bids for, has no line in
the signal log, because it is no signal. The live log says it once for each
reason, and `unsold` in the status says it until a sale goes out. It is not in
`problem`, because the bot may go on buying.

At every look the bot also asks `lossStop`.

- **The loss of the day** pauses the bot. It opens nothing new until midnight in New York,
  or until a win brings the loss below the limit, and then goes on by itself. What it holds
  is still managed. The status says `halted` with the problem `DAY_PAUSE`.
- **The loss of the run** and **the fall from the best point** end the run. Waiting orders
  are canceled and the status says `halted` and which limit it was. The owner starts the
  bot again.

A trade counts on the New York day it traded, a result on the day it was booked.
Fills can be reported late and in another order than they traded, and what a sale
made depends on what was held at that moment. So `recordFill` keeps the fills of
each market (`trades` in the books) and plays them again in the order they traded.
The profit of each day is then the same in whatever order the fills are booked. The
fills are forgotten together with their market. Books that an older bot saved come
without them. For such a market the order counts from the next fill on.

The loss of a day counts across runs. A run that starts after a loss on the
same day starts that far below its best point, so a new start does not begin the
day's limit anew. `pnlTotal` in the status counts that way too. `pnlRun` is the
profit of the run alone and `feesRun` its fees, and the page shows those as "This run".

**What counts to which run.** What an ended run still holds stays in the account when
the next run starts before the result is in. The live log says so when the new run
starts. The profit and the fees of a run come from its own orders alone: a result
counts to the run that bought, also when that run is over by then. Its row and its
curve in the history get it. When a later run sells what an earlier one bought, the
later one gets the price of its sale and the earlier one the result, so the two add up
to what the account made. `state.json` keeps what each run has traded in `shares`
until the result is in. The stops do not look at this: `pnlTotal`, the loss of the day
and the fall from the best point count everything the account books. So what such a sale
made or lost counts as soon as it fills, on that day, and not only once the result has
split it between the two runs.

**A change of limits during a run.** The run goes on with the new limits. The bot
writes a `limits` line into the signal log and adds the change, with its time, to
the run's row (`limit_changes`). `limits` in the row stays what the run started with.
The Bot page lists the changes above the orders of the run. A change that was made
under an older bot, which did not write them down, gets the time at which the newer
bot first looks.

With `flattenOnStop` the bot also sells what it holds when a run ends: orders
that can only close, that fill at once or not at all, up to five cents worse
than the best bid. Without it positions are held to the result.

## Orders

- An order is in `state.json` before it is sent. An id is used once. After a
  restart an order that had no answer is `unknown`: it counts as open at its
  full size, nothing else is sent for it, and the gateway is asked what became
  of it.
- `noteFill` is called for every fill the account newly books. A fill that is
  reported twice is booked once.
- A result is booked only when `canSettle` says that no order of that market
  can still trade.
- Kalshi can settle a market at a value between yes and no (`result: scalar`). Then
  each YES contract gets that value and each NO contract gets $1 less it, in the
  books, the limits, the edge tally and the backtests. Learning leaves such a market
  out, because neither side was right. The trade record shows the trade as settled at
  that value. If Kalshi names no value, the log says so and the position stays until it
  does.
- An order without an answer for 15 seconds is `unknown`. If its fate is still
  unknown two minutes after its last chance to trade, the run ends
  (`unknown_order`). The order stays in the books as open, and the bot stays
  switched on. It opens its place to trade again, which asks what became of
  every open order, and starts the next run once each has its answer. On paper
  the order ended with the place that had it. On an exchange the gateway keeps
  asking, and writes the order off once the exchange's lists prove that it
  never arrived. The bot never ends an order by itself: a trade that did happen
  would then be missing from the books.
- The owner can also clear such an order on the Bot page ("Clear this order",
  below the waiting orders). Look at the exchange first. The page writes the
  order's id into `clearedOrders` in `control.json`. The bot then counts the
  order as over, with a line in the signal log, and goes on by itself. It goes
  by its own books: it clears only an order without an answer, two minutes after
  its last chance to trade, and only once the run has ended. It sends nothing to
  the exchange. The id stays used, and a trade that turns up later is still
  booked.
- The books are compared with the exchange's positions every 30 seconds. When a
  difference is still there at the next comparison, the books take what the
  exchange holds. On an exchange the run goes on, because a person can trade on the
  same account: see "Money in and out, and trades by hand". On paper nobody else
  trades, so there a difference is a fault and ends the run (`position_mismatch`),
  and the bot starts the next one by itself.

**Saved books that cannot be read.** Books saved without `settled` or `peak`,
or with an order without `booked` or `mayHaveClosed`, are refused. The bot does
not take the lease, trades nothing, and says so in its log and in
`status.problem`, for example: `The saved books have no "peak". The bot does
not trade on books it cannot read.` Nothing repairs this by itself. The owner
looks at `state.json`, and removes it only when no order and no position is
open anywhere.

## Decisions at every change

One engine runs every bot, with real money and on paper, and there is no switch for it. What differs is the pace of the
rule ("The pace of a rule" in `docs/strategies.md`). A rule without a pace is woken, sees and decides as before.

- _What wakes it._ `hearMarket` in `start.ts` gets every change of a book, every trade and every index reading as the
  connection brings it. It wakes the bots with a rule at every change on that series, and no other. A look starts at
  most 20 ms after the event (`LOOK_GAP_MS`), and whatever comes in between is answered by the same look.
- _Newest state only._ `LiveInputs` is changed in place and nothing queues. Under load there are fewer looks, each by
  the newest state, and never late ones by an old state. What was joined is counted.
- _What a rule with a pace sees._ `MarketView.live`: the whole book with sizes, the newest trades with size and side,
  and the age of each input, beside the newest index and the odds. Both paces see it alike.
- _Never on a broken or old book._ After a gap in Kalshi's numbering, after a reconnect and until the new snapshot, the
  book is null. Then, and when the price is older than the limit for its age (5 seconds where that is off), the prices
  are hidden from the rule: it sends nothing, and its turn stays open. The hub follows the whole book of the current
  window of each up-or-down series alone, so a rule with a pace trades nothing on a ladder.
- _One order at a time._ While an order of the rule has no answer, or a cancel is out, nothing new is sent on that
  market. An order is in the books before it is sent, as for every rule.
- _Who goes first._ Each bot with real money has a thread of its own. The threads of paper bots after the first say to
  Linux that they can wait (`thread-priority.ts`), which costs them nothing while there is a processor to spare. In a
  look, cancels and sales leave before the log is saved.

**How fast it is.** `ChangeMeter` measures each bot by the minute and the status has it (`engineSpeed`): events and
looks, how many events a later look answered, how often a cap held a purchase back, event to decision and decision to
order (the middle and the slowest tenth), how busy the thread is, and processor and memory of the process. `bot_delays`
shows it as `engine`.

**What each order was decided by.** For a rule with a pace `turns/<hour>.json` also has `decisions`: one for every
order and every cancel, with the event that woke the look, ten prices of each side of the book, the last ten trades,
the age of each input, the odds and what the rule remembered (`packages/core/src/records/decision-log.ts`). Looks that
do nothing leave nothing. `replayDecision` makes the same decision again with the same code. What the rule would
have done between two of its orders cannot be replayed from it: that needs the recorder's order books.

**Kalshi's limits** (docs.kalshi.com/getting_started/rate_limits, January 2027). An order costs 10 tokens and a cancel
2, in one request or in a batch. The Basic tier refills 100 tokens a second for writes and saves up no more than that:
ten orders a second for the whole account. The client keeps to it (`packages/kalshi/src/rest.ts`), and a rule's
`perMinute` and the owner's limit of orders a minute lie far below it.

## Shifts and the lease

`state.json` holds a lease: who trades, and until when. A process renews it
with every save, at least every 30 seconds. It lasts 90 seconds.

- A process that starts while another holds the lease waits. It asks again
  every two seconds.
- A process whose shift is over (`BOT_SHIFT_MINUTES`) or that is told to stop
  places no new order, cancels what waits, saves, and then gives the lease up.
  It waits up to 30 seconds for the cancels to be confirmed.
- The next process takes the lease together with the books in one write. It
  marks orders without an answer as unknown, opens its gateway with the open
  orders, and trades only after the gateway has said what became of each.
- A process that dies gives nothing up. The next one takes over when the lease
  has run out, 90 seconds at most after the last save. Why it is no shorter stands at
  `TIMING` in `apps/bot/src/trader.ts`.
- A process that a service starts in the place of a dead one does not wait for that
  lease (`apps/bot/src/restart-place.ts`). The service ends the last process of a place
  before it starts the next one there, and names the place in `BOT_PLACE`. Should the last
  one still run, it sends nothing any more from the moment on that the next one starts:
  right before each order it looks at a file on the disk that the two share. In another
  place, on another computer, or without a journal the process waits as above.
- Every save is a compare-and-swap. A process whose save fails because somebody
  else wrote in between has lost the lease. It drops its gateway and sends
  nothing more.
- A save that gets no answer may have arrived all the same. The process
  remembers the hash of every such save. When the next one meets a version that
  is one of these, it is the process's own, and the save is made again on top.

A run goes on across shifts: the same run id, the same books, the same log.

An update on the server is such a handover too. The new version starts next to
the old one and waits, and then the old one is told to stop. It takes over between
two decisions of a minute, and goes on with the list of the newest decisions.
While a process waits for the lease, it follows the series that the books of the
holder name, so it hears their prices before it takes over.
The owner starts it on the Bot page: `docs/bot-on-aws.md`, "New versions".
`src/handover.test.ts` plays days on which shifts start late, twice or not at
all, and die: never two traders, no order lost or sent twice, one unbroken log.

On paper, an order that waited ends with the process that placed it, because
the paper exchange lives inside that process. The next shift sees it as
canceled and the rule places a new one.

## Learning in place of the web app

What the bots trade by comes from the web app's minute job and nights job (`docs/jobs.md`).
When that is four hours late, the bot starts a process that learns it with the same
functions (`runSelfLearning` in `packages/live/src/jobs/self-learning.ts`), only for the
series and coins that the bots of this server trade. There is one process at a time for all of
them, because the container has no memory for one a bot: the first thread starts it, and each
bot with real money tells it what it trades by (`Crew.learned`). So its lines are in the live
log of the paper bots. A turn takes 400 seconds at most. For up to three minutes of them it
waits for its turn at Kalshi, and what the datasets hold it learns without one. The next one comes
two minutes later while there is more to learn, a quarter of an hour later when something
went wrong or the wait was in vain, and otherwise when something is four hours late again.
`apps/bot/src/self-learning.ts` decides when, by what that thread reads every minute anyway:
nothing more is read, and while the jobs work nothing starts.

What the process has learned says so: `standInFrom` in `trust/` and in `jobs/nights.json` is how
far the web app had come before. The next lesson of a job takes it away. The log of the bot, the
messages to the owner and `/api/jobs/health` go by that, and not by how the runs of the jobs
ended: a run that found the work done ends as well as one that did it.

The process (`self-learning-process.ts`) is given the file store's token and no other
secret. It is last in line for the processor and the first to go when the container's memory
runs out. The status says so then (`learnerOutOfMemoryTs`), and the server sends a message. What the datasets hold it takes from there. The rest it reads from Kalshi's public API,
from the bot's address and always at 20 tokens a second, a tenth of what Kalshi allows an address
(`steadyBulkRest`). The jobs of the web app can be faster, the process beside the bot never is.
It keeps the parts of a day that it has read (`jobs/parts/`), and the history job uses them. Orders are counted by account, so it takes no room from
them. The bot ends it when a turn takes too long, and it ends with the bot. Whatever happens
to it, the bot trades on with what was learned last and says so in its log, once an hour at
most. It takes the lease of the jobs and writes what they would have written, but for
`standInFrom`: nothing is learned twice, and a version of the bot from before there was such a
process reads it like the rest.

## The signal log

Every line is one JSON object: `{seq, prev, hash, line}`. `seq` counts from 1
without gaps. `prev` is the hash of the line before, 64 zeros for the first.
`hash` is the SHA-256 of `seq`, `prev` and the line's text with its keys in a
fixed order. So a line cannot be changed, removed or moved without breaking
every line after it.

| Line     | Written                                             | Holds                                                                                                                              |
| -------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `run`    | when a run starts                                   | run id, mode, the rule's checksum, whether the run counts, the limits                                                              |
| `signal` | when the rule wants to buy, before the order leaves | market, side, the rule's reason, the quote, the book, the odds, how far their trust had learned, how late the index was, the order |
| `limits` | when the limits change during a run                 | run id, the limits from here on                                                                                                    |
| `fill`   | for every fill of a signal's order                  | price, size, fee, maker or taker, the exchange's time                                                                              |
| `order`  | when a signal's order is over                       | how it ended and how much filled                                                                                                   |
| `quote`  | 1, 3 and 5 minutes after a signal                   | the quote at that moment, or why there was none                                                                                    |
| `stop`   | when a run ends                                     | the reason and a sentence                                                                                                          |

A `fill` line can come after the `order` line of its order, when the exchange tells
of a trade late. A quote more than five seconds older than its moment is not written
down: the line then says that the newest price was too old.

A program that does not know a kind of line takes the line for a damaged one. So when
a new kind is added, the web app is updated before the bot.

**Before the result.** A `signal` line is dated before its market closes, and
it is in the store before its order is sent. The checker refuses a signal dated
at or after its close. The bot has no signal for a market whose result is
known.

**Checking it.** `checkSignalLog(store, viewer, expected?, { all }?)` reads the log
and proves the chain. It begins at the newest checkpoint, and with `all` at line 1.
With `expected` set to `status.signals` it also proves that the log ends where the
bot says it ends, which is what finds lines cut off at the end. It answers
`{ok, count, head, at, problem, checkpoint, notes}`: `at` is the number of the first
wrong line, `problem` is one sentence, `checkpoint` is the line it began at, and
`notes` says what else was not as it should be.

**Checkpoints.** The log grows for as long as the bot trades, and a check of all of it
takes longer every month. So a check that passed writes down a checkpoint for every
2,000 lines it has read: the number and the hash of that line. The next check reads
the 200 lines that end with the newest checkpoint, which have to add up to its hash,
and every line after it. So each line was read by one check at least. The bot itself
does this every 2,000 lines and once a day while it trades.

- A checkpoint that does not fit the log proves nothing, and neither does a list of
  them that cannot be read. The check says so and reads every line from the first one.
- A line that is changed after a check has read it is behind the checkpoint. Only a
  check of every line finds it.

**Reading every line.** On the Bot page, press **Check every line** in the panel
**Signal log**. With the lines of some years that takes minutes. On the server it
takes no page: `sudo ktrader-bot check`, which also looks at who trades
(`docs/bot-on-aws.md`, "New versions"). It reads the log of every bot and says for each
how many lines it read and with which hash the log ends. The bots trade on.

**One file for each past month.** The bot joins the small files of a month once the month
is over (in UTC) into `signals/months/<month>-<first line>-<last line>.jsonl.gz`. The
lines in it are the same, byte for byte, so every hash stays the same. `zcat` shows
them. The newest 40 small files always stay as they are, so a month of a quiet bot is
joined later. A month with more than 250,000 lines gets more than one file.

No line can get lost on the way, whenever the bot is stopped:

1. The bot writes the month's file.
2. It reads that file back, proves every line in it again, and compares it with each
   small file.
3. Only then it removes the small files. A run that was cut off goes on from step 2.

In between a line is in both files, and a reader takes the small one. A month with a
damaged or missing line is not joined, and the live log says why. A month's file that
is cut off or damaged is made again while all its small files are there. After that a
check names the file and the line from which on it cannot be read.

A version of the web app or the bot from before these files calls the joined lines
missing. So the web app is updated before the bot here too.

**When the log was changed under the bot.** The bot adds lines only to the chain it knows, and
looks at the file that a line goes into. When that file no longer ends where the bot left it (it
holds another line, lacks one, or has one that cannot be read), nothing more is added to the log
and nothing in it is lost (`apps/bot/src/signal-chain.ts`):

1. The run ends (`too_many_errors`), with the number of the line in the note.
2. The files of `signals/` go, as they are, into a folder beside it, `signals-<time>/`, with the
   time in epoch milliseconds. A file goes only once a copy with its bytes is there, a copy is
   never written over, and the work stops at the next file when the process no longer holds the
   lease. After years there are many files, and moving them takes minutes. The bot does it beside
   its looks: it goes on reading its commands, renewing its lease and writing its status, which
   says `Before that it puts the old signal log aside, which can take some minutes.`
3. A new log begins at line 1 with the lines that waited. The first of them names the end of the
   old log, as the bot had written it, in `previous`. A line about a signal of the old log has
   `signal: 0` and the old number in `oldSignal`, and that signal is not followed any further. The
   live log says `signal_log_restarted` and names the folder.
4. The next run starts by itself ("After an error").

**What the chain does not prove.** Somebody who can write to the store can
replace the whole log and `state.json` with a new chain that fits. To rule
that out, keep the head (`seq` and `hash`) somewhere else from time to time: on
paper, in a message, in the journal. A later check then has to arrive at that
head on the way.

## The live log

The panel **Live log** on the Bot page shows what the bot is thinking, newest
line first. It asks again every ten seconds while the page is on screen, and
not at all while it is hidden with its button.

| Kind      | Lines                                                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Decisions | One for every minute of a rule that buys in turns: the odds, both prices, both edges, and why it bought, passed or missed it |
| Orders    | Every order that was sent, refused, filled or ended, and the result of its market                                            |
| Problems  | Every warning and error, of any kind                                                                                         |

The sentence about a decision comes from `judgeTurn`, the same function the
rule buys by, so it cannot say anything else than what was decided. The words
are in `packages/core/src/sim/turn-words.ts`. The same lines go to the
process's output, on a server to `journalctl -u ktrader-bot@a`.

The bot keeps the newest 500 lines in `activity.json`, about eight hours, and
saves them at most every 15 seconds. That is up to about $1 a month in storage
operations. A save that fails costs lines on the page and nothing else.
Logins, tokens and keys are cut out of a line before it is saved. Nothing is
proven with this log: that is what the signal log is for.

## Gate 4: the price 3 minutes later against the price paid

The question of gate 4 is whether a signal is worth more than it costs. The log
answers it for every signal without the backtester's guesses:

1. The `signal` line has the quote at the decision (`quote`) and the best five
   prices and sizes of each side of the book (`book`).
2. The `fill` lines of that signal have the price really paid and the fee.
3. The `quote` line with `afterMs: 180000` has the best bid and ask three
   minutes after the decision.

`signalCosts(entries)` in `@ktrader/core` puts these together. For every signal
whose order went out it gives, in price units of the side that was bought
(1/10,000 dollar per contract):

- `quoted`: the best offer at the decision.
- `paid` and `paidWithFee`: the average price of what filled, without and with
  the fee.
- `after`: the middle of the spread 1, 3 and 5 minutes later. A side that is as good as won has no
  offer any more, and one that is as good as lost no bid. From 99¢ up and from 1¢ down the empty
  place counts as $1 or nothing, or the average would lack the favorites that went best.
- `after3m`: what the price after 3 minutes rests on, or why there is none (`PriceAfter`).
- `gain3m`: `after[180000] - paidWithFee`. This is gate 4 for one signal. Above
  zero, the contract was worth more three minutes later than it cost.

To read the gate for a run: take the signals of that run (between its `run` and
`stop` lines), leave out those where `gain3m` is null, and look at the mean of
`gain3m` weighted by `filledQty`, and at how many signals there are. A `gain3m`
of 425 means 4.25 cents per contract.

`gain3m` is null when nothing filled, or when there was no price to see three
minutes later. The `quote` line then says why: the market had closed, the bot
was not looking at that moment (a restart), or the newest price was too old. It is
null as well when a side of the quote is missing at a price between 1¢ and 99¢.
Count the nulls. Many of them mean that the answer rests on few signals.

`paid - quoted` is what the order lost against the price it saw: slippage on an
order that takes, or zero or less on one that waited and filled.

## Paper fills

The paper gateway wraps the engine's paper exchange (`createPaperExchange`),
the same one the simulator uses. Its rules go against us wherever there is
doubt:

- An order that takes gets the size on offer at the prices on offer, level by
  level, up to its limit, and pays the fee. What it took stays gone while that
  price is shown.
- An order that waits joins the end of the queue. It fills only once the size
  ahead of it has traded, or when somebody trades through its price.
- Orders and cancels arrive 250 milliseconds late and meet the book as it is
  by then.
- A market for which no order book comes, such as an hourly level, has only its
  best prices. Nothing behind them is offered to an order that takes, and what
  was taken at a price stays gone while a better price stands in front of it. An
  order that joins behind the best price does not know who waits ahead of it.
  Until the best price has come to its price or past it, it fills only when
  somebody trades through its price.

So a paper fill is never better than the true price. It can still be better
than a real fill would have been: a real order moves the market, and the paper
order does not. The trade record of the real-money bot is what shows the difference, and the recorded
books show which paper fills nobody would have made ("Fills against the recorded books" in
`apps/recorder/README.md`).

The paper exchange pays a market out when the stream shows its result. The stream
does that for a few minutes only. A result that the bot looks up after that goes
to the paper exchange too, when the books take it (`Venue.settle`).

## Notes for studies

The bot saves what studies of fills need to know of its own orders and decisions, for real money, on the demo
exchange and on paper. Of the app only the capture ledger reads it, and nothing is decided from it. Each field, its unit and
whose clock it is on: `packages/core/src/records/study-log.ts`.

- _Where_: `bot/<owner>/study/<yyyy-mm-dd>/<hh-mm-ss.mmm>.jsonl` in the shared store, in UTC, in the folder of each
  bot (`botFolder`). One line of JSON each. A file is written once (`apps/bot/src/study-log.ts`), and nothing
  changes or removes it. `readStudyLog` of `@ktrader/db` reads a span of time. A process that is killed loses what
  it had not saved: up to five minutes of turns, and a minute of orders that are over. Lines about a sealed day
  are sealed like everything else of that day.
- _`kind: "turn"`_: one for every turn that `turns/<hour>.json` counts, of every strategy and series, whether it
  wanted an order or not: the outcome, the reason in words, what the rule worked out for both sides (`reading`) and
  what it saw (`input`). When a turn is taken again, the last line counts. A rule without turns decides at every
  look, several times a second. Of it one look a minute is kept, with `outcome: null`, and the capture ledger goes
  by those where the rule wrote no signal down. A turn while the bot was off has no line: nothing was decided.
- _`kind: "order"`_: one for every order that left, once it is over: its moments (`times`, the same as in
  `order_times`), what the bot's own book held at its price before it was sent (`before`) and after it was accepted
  (`accepted`), and one of these two:
  - `queue`, at a real exchange: Kalshi's word on the place in the line. It is asked when the order is accepted,
    every half a second for the first 20 times and then every 10 seconds, and a quarter of a second after its end. A
    reading that is missing has `position: null` and an `error`, and never a zero. `askedTs` is null when nothing was
    sent, and `answeredTs` when no answer came. An order that was still out, or had just ended, when the bot stopped
    has no reading at its end.
  - `paper`: when the order reached the pretend exchange, which delay that assumes and from where, the book it met
    there, how many contracts waited ahead and what moved them, and the book or trade of each fill. Kalshi never
    hears of such an order, so nothing here is called `exchangeTs`.
- _`kind: "lost"`_: so many lines were dropped, because the store did not answer for too long.

What Kalshi says of a place in the line (its API documentation, January 2027):
`GET /portfolio/orders/{order_id}/queue_position` answers `queue_position_fp`, the contracts that trade before the
order at its own price, by price and then time. Better prices are not in it, and `0.00` is the front. An order that
is over still gets an answer until Kalshi archives it. The socket says nothing of it. A question costs 10 tokens of
the budget for reads, and orders and cancels spend another budget. The bot asks only while half of its own read
budget is left and no other read waits (`Call.spare` in `packages/kalshi/src/rest.ts`), and tries once.

Four traps for who reads it:

- `seq` is Kalshi's number of the last message in the book. It counts within one subscription of one connection, so
  the recorder has another number for the same message. Match by `ts`, which is Kalshi's.
- The bot hears of its book at most every tenth of a second. `accepted` and the books after it can have the order
  itself in them, so the quantity at its price is not the quantity ahead of it.
- On paper `ahead` is what the pretend exchange assumes: the whole size at the price when the order arrived, less
  the trades there and what a newer book shows to be gone. It is `null` where the market came without a book and the
  order stands behind the best price.
- A bot of a version from before pull request 459 wrote an `answeredTs` also where no answer came. Leave it out in a
  reading with the error "Kalshi did not answer in time." or "The connection to Kalshi failed.". Such a bot also wrote
  an `askedTs` with "Not asked: the rate limit is near.", and no `answeredTs` with an error that begins with 429.

Decided on 2 January 2027 by the agent that built it, no ADR number: cloud session. The notes have files of their
own and are no field in `turns/<hour>.json`: that document is written whole every minute, and with the inputs in it
the save would take time from the thread that trades.

## Predictions

A bot on paper writes down one row for each decision: which model gave which odds, from which inputs, how old each
was, and Kalshi's price at the same moment. Each field: `packages/core/src/records/prediction-row.ts`. The rows say
later how good the odds were, and show that they can be made again.

- _Where_: `bot/<owner>/predictions/<yyyy-mm-dd>/<hh-mm-ss.mmm>.jsonl` in the shared store, in UTC. A file is written
  once (`apps/bot/src/prediction-log.ts`), and nothing changes or removes it. The name is when the save began that got
  through, and it gives up after about 10 seconds. That is 15 seconds before the market closes or earlier, so nobody
  knew the result. A row that was made after that is saved 3 seconds later. While the store is away the batch is tried
  again every minute, each time under a new name, so a file that came after the close says so.
  The `bot-records` job copies the rows to the lake, as `kind: "prediction"` of the type `study` in `bot_log`.
- _Which decisions_: every turn that is counted, with an order or not, and every order and cancel of a rule without
  turns. Of its other looks one a minute is kept (`use: "sample"`). No row stands for a moment at which no bot
  decided: for odds at fixed moments there is the web app's journal, which has one for each contract and minute.
- _A turn that is told late_: a turn without a purchase is told once it is over, which for a rule that buys at every
  change is up to 15 minutes after the look that settled it. The row has that look, and `madeAt` is its moment. What
  the bot sells in the look that tells it has a row of its own. `turn` is when the turn began, as in the ledger.
- _Made again_: `inputs` holds the numbers themselves, and `inputsHash` is over their names, versions and values.
  `rebuildProblem` makes the odds again with the code of today and compares to a billionth. Odds of a package, or of an
  older version of the engine, cannot be made again, and it says so. Whoever changes how the engine works out odds
  changes `ENGINE_VERSION`.
- _`state: "fallback"`_: the odds are Kalshi's price and nothing else, and `why` says what was missing.
- _Ranges_: `low` and `high` are null. `shareError` is no range of the odds: it says how well their share is known.
- _Never in the way_: the trader hands over what it saw after the orders of the look have left. The rows are made
  after the look, a few at a time, and nobody waits for a save. A prediction that fails or does not fit is counted in a
  line of `kind: "predictions_lost"`. A bot with real money writes none.
- _For readers_: `readPredictions` of `@ktrader/db` asks for a rule on what may be read. A row about a market under the
  test of January stays unread until then (`mayBeSealed` in `packages/live/src/jobs/seal.ts`).
- _Checked and scored_: `packages/live/src/predictions/cli.ts` reads the rows of finished days. `check` says whether every turn
  and purchase has its row, saved before the market closed, and makes 1,000 rows of each bot again. `score` compares the
  odds with Kalshi's price by the slices of `@ktrader/core/learning/skill`. `delays` says whether orders leave later since
  a bot has the log than in the days before. It needs a file with the bots under a blind test and reads nothing of them.
  Whoever writes another reader leaves out the same bots.

## The demo exchange

Set `BOT_ALLOW_DEMO=true` and the demo key, and set the mode to `demo` in the
plan. The process then reads the demo exchange's prices and trades through
`KalshiGateway` in demo mode. It refuses paper in that process, because paper
needs the real prices. Books on paper and on the demo exchange are kept apart:
changing the mode needs books with nothing open, and puts the other books on a
shelf.

The gateway only talks to Kalshi's demo addresses. It cannot be given another
address outside this computer.

**What is proven:** the same trader code against the stand-in exchange in
`packages/kalshi/src/testing`, through the real gateway, the real signing and
real sockets on this computer.

The engine's odds need Bitcoin prices. They come from Kraken, Bitstamp and the
real Kalshi's public data, not from the demo exchange. Results on the demo
exchange come from the stream only.

## Real money

A bot with real money is a trader of its own in a thread of the same process, with the live
gateway (`apps/bot/src/venues.ts`). How several of them share the account is under "Many bots". It trades when its owner has pressed Start on the real-money
side of the Bot page, and until the owner presses Stop.

- **The start** needs a bot that is there. The web app refuses it when the real-money bot
  has never reported, or not within the last minute, when no process holds its lease, and
  when it says before the first start what keeps it from trading, such as a missing key. A
  start on paper may wait in file storage. One with real money may not: it would trade
  later, at a moment nobody chose.
- **Before the first start** the bot only reads the account: the cash and the positions. It
  changes nothing there. So whether the key may trade shows only once the bot starts.
- **Order groups.** From the first start on, the bot puts its opening orders into an order
  group at Kalshi, so that one call can cancel them all. It saves the ids of the groups it
  made in its state, and it stops and deletes only those. The groups of other bots and tools on
  the same account, and orders placed by hand, stay as they are. A bot from before this did not
  save the ids. The next one recognizes such a group by the orders in it that had not ended.
  A group without one stays at Kalshi, also as the mark of a stop. So stop the bot before
  you update from such a version.
- **The key.** It uses `KALSHI_TRADE_API_KEY_ID` and `KALSHI_TRADE_PRIVATE_KEY` when they are
  set, and otherwise the key that reads the prices. The key needs the right to trade at
  Kalshi. Without one, or when Kalshi refuses it, the Bot page says what to set, and the
  paper bot goes on. It trades in the account that is picked on the Bot page. See
  "A subaccount of its own".
- **The money.** The books go by the cash at Kalshi, at the start and all the time after it.
  The profit, the fees and the limits count what the bot itself trades. See "Money in and
  out, and trades by hand".
- **The strategy, the size and the limits** are what the owner chose. See "Which strategy
  a bot trades", "Money and trade size" and "Limits and stops".
- **The books** are compared with Kalshi's positions every 30 seconds. See "Orders".

No test, script or check places a real order. The tests run the same trader against a
stand-in for the exchange on this computer.

### Money in and out, and trades by hand

People use the account while the bot trades in it: they take money out, pay money in, and
trade by hand, also in the bot's markets. None of that ends a run or needs a new start.

- **Kalshi says how much money there is.** The bot reads the cash after each of its trades,
  every 30 seconds, and right before each turn of a rule that buys in turns (`CashWatch` in
  `apps/bot/src/cash.ts`, `takeCash` in the trader). It takes the number also while it holds
  something. Each size counts from it, and all of it may be used.
- **When Kalshi refuses an order for lack of money**, somebody was faster. The bot reads the
  cash on every exchange at once and buys what the cash here covers, in the same turn.
- **An account that cannot pay for a hundredth of a contract** ends nothing. The turn says in
  dollars and cents what is there and what the smallest order costs, and the bot buys again
  by itself when money is there. When open orders hold the cash, one of the same look as well,
  it says how much of it is free (`freeCash` in `packages/core/src/risk/account.ts`).
- **Money that moves is no profit and no loss.** A loss limit that is a sum counts every cent
  that the bot lost. One that is a share keeps the share: $100 lost $10 and $60 are taken out,
  so a tenth is lost, as before. A trade counts with the share that it had of the account when
  it was bought. So taking money out never ends a run, and paying money in hides no loss
  (`followMoney` in `packages/core/src/risk/loss-base.ts`).
- **A trade by hand** in a market of the bot shows in Kalshi's list of positions. One list can
  trail on any market, so each market is judged by itself: when two lists, some seconds apart,
  hold the same other count there than the books, the books take what the account holds. The bot's own
  contracts are told apart by the ids of its orders. `state.json` keeps them in `shares` and
  what a person holds beside them in `byHand`.
- **What a person bought stays theirs.** The bot never sells more than its own orders bought.
  The profit of a run, its fees, and the measured edge are about its own contracts at its own
  prices, also when a person sells them by hand before the result. So is all that the app shows
  as the bot's: today's and the total profit, open trades and the line about a result. The status
  has `ownPositions` for it beside `positions`, which is what the account holds. Read it with
  `botsPositions` in `packages/core/src/bot.ts`. A profit made by hand goes to the sum that the
  books started from and to no day (`withoutHandProfit` in `apps/bot/src/books.ts`). On a
  market without such a trade the books count all that the account booked. On one with such a
  trade they count what the bot's orders of all its runs made together (`ownOfBooked`).
- **The size of the account measures nothing.** A percentage of success divides by what the
  bot's contracts cost (`returnOnPaid`), never by the account.
- **A stake by the edge** counts what the bot's own orders bought on that market, and no trade
  by hand: what a person buys there leaves the bot its whole stake, and what a person sells
  of the bot's is not bought again (the owner's decision of 2 January 2027, `ownOnly` in
  `SizeChoices`). A run that started before this counts what the account holds, whoever
  bought it, until the next start. The account is worth the same to the stake before and
  after such a buy, less its fee, and the limit for the loss on one market still counts all
  that the account holds there.

Kalshi keeps the cash of an account apart for each of its exchanges, and an order can use only
what is on the exchange of its market. The bot counts the cash on that one and brings the rest there, as
below. A bid that waits in the book can hold cash back that the balance still shows. Kalshi does not
document at which price.

To keep the bot's money and trades apart from everything else, give it a subaccount.

### Cash on Kalshi's other exchanges

**A balance is always the whole predictions account** (the owner's decision of 31 December
2026): `predictionsBalance` in `packages/core/src/predictions-balance.ts`, the cash of all
exchanges and what is open at cost. The Bot page, the bar on every page, the list of bots and
the answers to agents take it from there. Never show `cash` of the status as the balance, and
never call an exchange "the part for crypto": that reads like Kalshi's account for coins, which
ktrader does not read. Until Kalshi has said what lies on the other exchanges the balance is
"not known yet", because a number that lacks a part is a wrong one.

While a run with real money is under way, the bot moves the account's cash to the exchange that it
trades on (`apps/bot/src/cash-moves.ts` and `cash-lists.ts`, `bringCash` in the trader). It uses Kalshi's
`POST /portfolio/intra_exchange_instance_transfer`, which only moves cash between the exchanges of one
account. Nothing in this repository asks Kalshi to pay money out.

- **When.** Only in a run that was started and has not ended. Not before one, not after it, not on
  paper, and not while the bot opens nothing new. It asks for the cash on the other exchanges and for the
  list of transfers every 15 seconds, before each turn, and right after an order that Kalshi refused for lack
  of money. Cash that is less than 5 seconds old waits, because Kalshi's list trails. So money that is paid in
  during a run can be spent after about half a minute.
- **What it counts for.** Cash that the bot is bringing counts for the size of a trade as if it were here
  (`worth` in the status). An order never asks for more than what is here. One that is smaller for that, or is
  not sent at all, says how much is on its way. Cash that stays where it is counts for nothing.
- **Never twice.** Each move has an id of its own (`client_transfer_id`), which is saved in
  `state.json` before the request leaves. Until Kalshi's list says how that move ended, no other one
  begins. After a lost answer or a restart the same move goes out again under the same id, and Kalshi
  takes an id once.
- **When it fails**, the live log says why once (`cash_not_moved`), the run goes on, and the bot tries again
  after 30 seconds, then after twice as long each time, up to an hour.
- **When nobody knows what came of it**, the live log says so at once, and the page after a minute: Kalshi
  answered a move with an error of its own or not at all, has had a transfer on its way for more than a minute,
  or does not give out its lists. The bot asks for the same move again, and after an hour for a new one.
- **All of it, whoever moved it away** (the owner's decision of 2 January 2027: the bot leaves no cash alone).
  Only the exchange where another bot of the account trades keeps its cash. The ids of the bot's moves begin
  with "ktrd" in hexadecimal, so the list tells them from everybody else's.
- **Kalshi moves cash by itself as well.** For an order that a person places in its app or on its page it
  [moves what is missing](https://docs.kalshi.com/getting_started/exchange_sharding) to the exchange of that
  market, from the bot's exchange too. What the order does not use, as after a bid that was canceled, stays
  there until the bot brings it back, within half a minute.
- **Kalshi's automatic rebalancing** is off until somebody switches it on. It then moves cash every 10 seconds to
  the shares that were set there, away from the bot's exchange too. The bot brings it back each time, so leave it off.
- **The setting** is "Use the cash in every part of the account" on the Bot page, `moveCash` in the money
  settings, and `movesCash` for `bot_set_money`. It is on until somebody switches it off.
- **The key** needs the scope `write` or `write::transfer`. With `write::trade` alone Kalshi refuses, and the
  page and the log name the scope that is missing.
- **When cash stays where it is**, the Bot page says how much, why, and where a person moves it
  (`cashStuck`). When the bot has nothing at all to trade with, the server sends a message too
  (`docs/bot-on-aws.md`).
- **In a numbered subaccount** the bot moves nothing, says so from the first look on, and the page has no switch
  for it, except to switch it on again after it was off. Kalshi's call for that takes no id, so a repeated request could move money twice.
- **Going back to the version before** is refused while the setting is off and that version does not read it: it
  would take its settings for damaged and not trade. The server notes what each version reads (`settings` in
  `release.json`, `LATE_SETTINGS` in `packages/core/src/release.ts`).

Kalshi does not document on which exchange a deposit lands, from which one a withdrawal is paid,
whether cash behind an open order can be moved, and whether its list of transfers shows the ones that it made
by itself. Should it leave them out, that cash comes back to the bot's exchange within seconds.

### When Kalshi lists the contracts on another exchange

The crypto contracts are on exchange 2 (`CRYPTO_SHARD`). Kalshi says that it adds exchanges
over time and that a listed market does not move, so one day the next contracts of a series
can be on another one. The bot with real money follows them (`followMarkets` in the trader):

- **It trades on one exchange at a time**, the one with the contract of the plan's first
  strategy that closes next (`shardToTrade` in `packages/core/src/plan-legs.ts`). When Kalshi
  does not say where a market is, the bot stays where it is.
- **It goes there once nothing of its own is open** on the old one. Until then it buys
  nothing, and its last results come in as always. Then it opens the new exchange like
  after a start: it asks for the cash, the orders and the positions there, and makes an order
  group of its own. The run, its record and its edge go on.
- **What a person holds by hand on the old exchange** stays theirs, and leaves the books.
- **The number is in `state.json`** as `shard`. It is missing until the bot has gone
  somewhere for the first time, so an older version reads the same books. That version trades on
  exchange 2 only.
- **A set with contracts on two exchanges** trades the ones on the exchange of its first
  strategy. The Bot page says so, and the count of turns has the others under `exchange`.
- **After the loss of its disk** the bot asks Kalshi for its orders on all exchanges and goes on
  where the newest one went.

The bot then brings its cash along, as "Cash on Kalshi's other exchanges" says. The paper bot has no
exchanges.

### A subaccount of its own

Kalshi can split one account into numbered subaccounts. Number 0 is the main account. It
is the one that Kalshi's own pages trade in. The bot trades real money in one of them at a
time. In a subaccount its money, its positions, its orders and its order group are apart
from yours, and you can trade by hand in the main account while it runs.

**You pick the account on the Bot page**, under "Settings", "Kalshi account". The page lists
each account that the bot's key may use, by number and with all predictions cash in it. What of
that the bot could not trade with yet stands below the choice. With only one account it shows no choice. An agent and the command line do the same with
`bot_set_kalshi_account`. Rules for all three are in `accountProblem`
(`apps/web/app/bot/kalshi-account.ts`).

- **When it goes there.** A bot that is off goes at its next look, so the page shows the
  other account's cash before you start it. A bot that runs ends its run and goes on there
  in a new one, without a new start (`accountPicked` and `changeAccount` in the trader).
- **Nothing of its own may be open.** The choice is refused while the bot has an order out, or
  contracts without a result. When it bought something in the moment before, it stays until
  that has its result, and buys nothing more until then. What you hold by hand does not count,
  stays yours, and leaves the books.
- **What goes along.** The strategy, the size, the limits, the record, and the profit and loss
  of the day. The books take the cash of the other account, as after a payment, with the first
  answer from there and before the first order, also when a person holds contracts there
  (`awaitsCash` in `state.json`, the same after a move to another exchange).
- **Nobody picked one.** The bot trades in the account that `KALSHI_TRADE_SUBACCOUNT` names, or
  else in the main one. A choice on the page comes before that setting, for good: `state.json` keeps
  it as `subaccount`, also when the commands are damaged later. Without a choice nothing is
  written there.
- **What it reads and writes.** Every request names the account, and a message about
  another one changes nothing in the books. The size of a trade counts the money of the
  account only.
- **The check.** Before anything else the bot asks Kalshi which accounts the key may use.
  When the one that it is told to trade in is not among them, the bot does not start, and the
  Bot page says so. It asks again by itself, so another choice there or a change at Kalshi is
  enough. Another key or setting needs a restart.
- **An older version of the bot** takes commands that name an account for damaged ones, and
  looks for its contracts in the account of its server. So the page offers the choice only to a
  bot whose status has `accounts`, and `withoutAccounts` says why there is none: no bot has
  reported yet, or it is an older one. A bot that is moved back to such a version after a choice
  trades nothing until it is moved to a newer one, and its contracts have to end before.
- **The books job follows the choice.** It compares the cash of each bot in the account that its
  status names, and the trades of all bots in every account that the web app's read key can see.
  So that key must not be locked to one subaccount, unless all of them trade there.
- **The demo exchange** always uses the main account of the demo key.

You make the subaccount yourself. Neither the bot nor the web app does any of these steps.

1. **Stop the real-money bot** on the Bot page, and wait until it has nothing open. Before
   that the page refuses another account.
2. **Have one order placed through the API** among the last 100 orders of the account.
   Kalshi asks for it before the next step. An order that the bot placed counts. One from
   Kalshi's page or app does not.
3. **Get ready to call Kalshi's API.** On
   [your profile at Kalshi](https://kalshi.com/account/profile), create a key with full
   access and save it as `setup.key` in a new folder outside this repository. Save this
   as `kalshi.mjs` in the same folder:

   ```js
   import { constants, createPrivateKey, sign } from "node:crypto"
   import { readFileSync } from "node:fs"

   const [method, path, body] = process.argv.slice(2)
   const ts = String(Date.now())
   const key = createPrivateKey(readFileSync("setup.key"))
   const text = Buffer.from(`${ts}${method}/trade-api/v2${path}`)
   const signature =
     key.asymmetricKeyType === "ed25519"
       ? sign(null, text, key)
       : sign("sha256", text, {
           key,
           padding: constants.RSA_PKCS1_PSS_PADDING,
           saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
         })
   const answer = await fetch(
     `https://external-api.kalshi.com/trade-api/v2${path}`,
     {
       method,
       body,
       headers: {
         "Content-Type": "application/json",
         "KALSHI-ACCESS-KEY": process.env.SETUP_KEY_ID,
         "KALSHI-ACCESS-TIMESTAMP": ts,
         "KALSHI-ACCESS-SIGNATURE": signature.toString("base64"),
       },
     }
   )
   console.log(answer.status, await answer.text())
   ```

   In that folder, run `export SETUP_KEY_ID=` with the id of the key behind it.

4. **Raise the API level to Advanced.** Kalshi makes subaccounts from that level on. An
   answer of 403 means that step 2 is still missing.

   ```bash
   node kalshi.mjs POST /account/api_usage_level/upgrade
   ```

5. **Move the bot's money to the crypto exchange** inside the main account, on
   [Kalshi's page for it](https://kalshi.com/account/exchange-indexes). Kalshi runs several
   exchanges, and the Bitcoin markets are on number 2.
6. **Make the subaccount** on exchange 2, or on the one that the live log named last
   ("When Kalshi lists the contracts on another exchange"). The answer has its number. The
   steps below use 1.

   ```bash
   node kalshi.mjs POST /portfolio/subaccounts '{"exchange_index":2}'
   ```

7. **Move the money into it.** The amount is in cents, so 10000 is $100.

   ```bash
   node kalshi.mjs POST /portfolio/subaccounts/transfer "{\"client_transfer_id\":\"$(uuidgen)\",\"from_subaccount\":0,\"to_subaccount\":1,\"amount_cents\":10000,\"exchange_index\":2}"
   ```

8. **Pick the account on the Bot page**, look at the money that it shows, and press Start. It is
   in the list within a minute when the bot's key may use every account.
9. **Delete the key from step 3** on your profile at Kalshi, and delete the folder.

A key that is locked to the subaccount keeps the bot out of your other accounts at Kalshi as
well. It is not needed for the choice. To make one, do this before step 8. It may only read and
trade, and cannot move money. The private key stays in `bot.key`, and Kalshi gets the public one.

```bash
openssl genpkey -algorithm ed25519 -out bot.key
openssl pkey -in bot.key -pubout -out bot.pub
node kalshi.mjs POST /api_keys "$(node -p 'JSON.stringify({name: "ktrader bot", public_key: require("fs").readFileSync("bot.pub", "utf8"), scopes: ["read", "write::trade"], subaccount: 1})')"
```

Give the bot `KALSHI_TRADE_API_KEY_ID` with the id from the answer and
`KALSHI_TRADE_PRIVATE_KEY` with the content of `bot.key`, and restart it. On a server they are
parameters in Parameter Store (`docs/bot-on-aws.md`).

To give the bot more money later, repeat steps 5 and 7 with a new full-access key.

Subaccounts do not separate everything:

- **Trading with yourself.** Kalshi never lets two orders of one account trade with each
  other, in whatever subaccounts they are. The newer order says which of the two ends. The
  bot's orders say: end mine. So the bot never cancels an order that you placed. Its own
  order then ends as canceled, with what had filled before, and the run goes on. It can
  miss a trade that way. The other way round, your new order can meet one that the bot has
  waiting. Kalshi does not document what orders from its own pages say. Either yours ends,
  or the bot's does, and the bot counts that as canceled too.
- **The limits of the API.** Kalshi counts requests for the whole account. Other programs
  with a key of the same account use up the same allowance as the bot.
- **The number of open orders.** Kalshi's limit counts all subaccounts together.
- **Position limits.** Kalshi's pages on subaccounts and balances name no limit on the
  position of a whole member, and do not say that subaccounts have limits of their own. The
  rules of a market can set one. Take it as one limit for you and the bot together.
- **The market.** Your orders change the prices and the sizes that the bot sees, as anybody's do.

## Tests

```bash
pnpm --filter bot test                  # everything, with 40 seeds of the simulation
SIM_SEEDS=3000 pnpm --filter bot test   # the simulation with many seeds
```

| File                              | What it proves                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `real.test.ts`                    | Real money on a stand-in exchange: starts, sizes, restarts, another tool's orders, a refused or missing key       |
| `shared-account-*.test.ts`        | Real money while people take money out, pay money in, and trade by hand in the same market                        |
| `cash.test.ts`                    | When the cash is read at the exchange, and what counts after a refusal for lack of money                          |
| `cash-moves*.test.ts`             | Cash on another of Kalshi's exchanges: moved once, after a restart, a lost answer or a refusal, and only in a run |
| `another-exchange.test.ts`        | Kalshi lists the next contracts on another of its exchanges: the way there and back, and what stays behind        |
| `subaccount.test.ts`              | The bot in its own subaccount while a person trades in the main account, and a setting that does not fit the key  |
| `kalshi-account.test.ts`          | Another account at Kalshi: stopped and started again, while it runs, while something is open, and nobody picks    |
| `whole-contracts.test.ts`         | A market that refuses a part of a contract: the same turn, the turns after it, a bid that goes first              |
| `ladder-*.test.ts`                | An hour of price levels as one market: on paper, with real money, and the whole process with the real engine      |
| `bid-first.test.ts`               | What the bid of a turn left after a restart, without the index, and without news about the orders                 |
| `trader.test.ts`                  | The paper bot: starting, limits, save then log then send, stops, results, the quotes after a signal, counted runs |
| `guards.test.ts`                  | Permission, restart, handover, a lost lease, an order nobody can find, the log and its checker, bad books         |
| `turn-trace.test.ts`              | The live log: every turn told once, missed turns, refusals                                                        |
| `turn-counts.test.ts`             | The count of turns and orders, a price, a store or the end of the minute that comes late in a turn                |
| `safety.test.ts`                  | New code, a broken log or database, results and trades that come late, changed limits, saves without an answer    |
| `clock.test.ts`, `start.test.ts`  | The bot's time on a computer whose clock is wrong, is set back, leaps ahead or slept; the process that uses it    |
| `order-delay.test.ts`             | The way from an index reading to its order: in the log, in the counts, and without a change to any order          |
| `frame-times.test.ts`             | The samples of the reaction time: taken from real prices of a run, and without a change to any order              |
| `sent-dates.test.ts`              | How long ago an order left once the clock was set back: orders in a minute, a lost answer, an order that waits    |
| `waiting-messages.test.ts`        | Messages that wait at Kalshi move neither the bot's time nor pass for new prices, on one line and on several      |
| `journal.test.ts`                 | The books on this disk: a store that does not answer, a death, a disk that is gone, two processes in one place    |
| `activity.test.ts`                | Saving the live log: how often, two processes, a store that fails, nothing secret in a line                       |
| `*self-learning*.test.ts`         | Learning in place of the web app: when, a week of it, a process that crashes or hangs, orders at the same looks   |
| `demo.test.ts`                    | The trader through `KalshiGateway` against the mock exchange: lost and late answers, refusals, part fills, drops  |
| `sim.test.ts`                     | Seeded days behind a bad line, a failing store, deaths and handovers, against the unreliable exchange             |
| `paper-gateway.test.ts`           | Paper fills are never better than the price on offer                                                              |
| `books.test.ts`, `config.test.ts` | The helpers for the books, and the settings                                                                       |

No test sends anything to Kalshi. The mock exchange listens on this computer
only.

## Known limits

- **The age of a quote** is the time since Kalshi's last word, not since the
  price last changed. Every message on the connection shows that all prices up
  to then have arrived, so a steady price stays fresh. When no message comes, the
  feed pings Kalshi about once a second, and the answer moves that time on. When
  Kalshi does not answer, or has been silent about order books for 13 seconds,
  prices grow old, and above `maxQuoteAgeMs` (5 seconds by default) a buy is
  refused, also one that only sets off what is held. The refusal is in the log. A
  sale goes out at any age, so that the bot can always get out. `pings` in the status,
  `pingsToKalshi` in `ktrader bot_status`, says how many pings were sent and answered
  since the bot started, how long the slowest answer took, and how many connections were
  opened. `old_price` in `counts` is how often a turn was refused for the age of a price.
- **How sure an age is.** The bot dates Kalshi's messages by a question: what comes after
  the answer left Kalshi after the question left the bot. An age is never younger than that
  proves, and it can come out older by about the time a ping takes there and back. The
  bot's own estimate of the index is not used while nobody can tell how far the two
  clocks are apart, as on a line that takes over half a second.
- **Without a Kalshi key** the hub reads prices once a second. When Kalshi
  answers slowly they are too old for the limits, and the order is refused. Nobody
  compares the clocks then, so the bot goes by its computer's: see "The bot goes by
  Kalshi's time". The turns, the close of a market and the paper fills of a waiting order
  are off by as much as that clock is.
- **Operations on the store.** A running bot saves about twice a minute when
  nothing happens, and once per look in which something does. Reading the
  commands every five seconds is about 17,000 reads a day.
- **Trades made by hand** on the same Kalshi account, in a market where the bot trades too,
  net with the bot's contracts there: YES and NO of one market cancel each other at Kalshi.
  The bot goes on, and its record counts its own contracts as if nobody had touched them.
- **On a server** it is one process (`docs/bot-on-aws.md`). A broken machine
  stops the bot until AWS or the owner starts it again. Shifts work too, in a
  function that runs for a set time. The bot is never part of the web app.
- **A cleared order on the demo exchange.** The gateway keeps the market of a
  lost order closed for new orders until it has forgotten that order.

## After an error

The bot is made to be left on. An error ends at most the run that is under way, and the
bot starts the next one by itself. Two things switch it off: the owner, and one of the
owner's loss limits for the run.

**Ends that the bot could not foresee.** Three reasons are about what the bot knows, not
about money:

| Reason              | What happened                                                                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `position_mismatch` | On paper: a market holds something else than the books say, in two lists some seconds apart. On an exchange: an order was filled and its trades were never told |
| `unknown_order`     | An order has had no answer for two minutes after its last chance to trade                                                                                       |
| `too_many_errors`   | The exchange or the gateway stopped trading, an order group was stopped or is gone, trading could not be resumed, or the signal log was changed under it        |

After one of these the bot stays switched on: `enabled` stays true in `control.json`. It
tells its place to trade to stop and waits for that. Then it opens a new one, as a new
process would. A place to trade that starts asks the exchange what became of every order
without a final answer, and reads the positions and the cash. After that:

- Where two lists in a row show the same difference from the books, the books take what
  the exchange holds, at the cost the exchange names. No profit and no loss is booked for
  the difference. The part that the bot's own orders traded counts to the run, and the
  market is then left out of the measured edge. The rest is a trade by hand
  (`unbookedPart` in `apps/bot/src/books.ts`).
- An order stays open until the exchange has said what became of it. A start that fails,
  or that says nothing about an order, is no answer. The bot never ends an order by itself.
- When a list agrees with the books and no order is open, the next run starts in the same
  look, with a new run id. The strategy, the money settings and the limits are the ones in
  `control.json`.

**What a new run knows of a window.** A rule that buys in turns counts its buys of a market
in its memory, not by what is held. So a new run takes over, for each strategy whose rule is
the same as in the run before, how often it has bought a market, counted as within a run, and
until when it pauses there. A strategy takes over from the one of its name, and under a new
name from those that had its rule (`apps/bot/src/carried-turns.ts`). That holds for every new
run: one that the bot started by itself, one for another plan and one after a stop. A rule that
has bought `maxEntries` times in a window buys no more there. A strategy whose rule changed
starts over, and so does every strategy with the books of another mode or of a new paper
account.

**The waits.** The first try comes 5 seconds after the end. Each try that does not get
there doubles the wait, up to 5 minutes, and the tries go on for as long as it takes. A
run that the bot started this way and that ends again within 5 minutes goes on counting.
So a fault that stays costs one try every 5 minutes, not one every 5 seconds.

**What the status says.** On its way back the bot has `state: "starting"`, the reason in
`stopReason`, and a `note` like this one: `The last run ended: On <market> the
exchange shows 0 contracts and the bot's books show 5. The bot reads its positions, its
cash and its orders from the exchange again and goes on by itself. The 2nd try comes at
14:05:10 UTC.` When the exchange cannot be read, or has not said yet what became of an
order, the note says that as well. Every end and every new run has a line in the signal log
(`stop` and `run`) and a row in the history. The live log has a line for each step:
`run_ended`, `exchange_reread`, `position_taken` and `run_started`.

**The owner's word comes first.** A stop is obeyed at once, also on the way back: nothing
is tried while the bot is off, and the next start puts the books right before it trades. A
permission that has run out stays run out, and the status says so. When the owner asks for
another mode or a new paper account while something is still unknown, the bot reads the
exchange again first.

**Ends that follow the owner's money settings.** `total_loss` and `drawdown` do what the
settings say: the bot switches itself off, and the owner starts it again. The loss limit
of the day is a pause until midnight in New York.

**Commands that cannot be read.** When the store does not answer, the bot goes by the
last commands it read. It does the same when `control.json` has something in it that this
version of the bot does not know, as after an update of the web app alone. `status.problem`
then says: `The commands were saved in a form that this version of the bot cannot read.
Update the bot's program. Until then it goes by the last commands it could read, and it
still obeys a stop.` A stop in such a document is obeyed, and sells what is held when it
says so, because the two settings for that are read on their own (`readBotSwitch`). A
process that starts in that time obeys such a stop too. Otherwise it decides nothing until
it can read the commands: it ends no run and starts none.

**The bot goes by Kalshi's time** (`apps/bot/src/clock.ts`). A market closes and an order
ends by Kalshi's clock. Each connection to Kalshi measures how far the clock of the bot's
computer is off (`ConnectionOptions.measure`), and the whole process reads the corrected
one: turns, ages, orders, signatures, the lease and every date it saves. Three messages have
to agree on how far it is off, because one can have a wrong date (`AGREED` in
`packages/kalshi/src/connection.ts`), and a connection that the others contradict is not
followed (`isCredible` in `clock.ts`). Messages that wait at Kalshi before they leave make
its clock look further back than it is, never further ahead. So a new connection that puts
it further back is believed only when the computer's clock agrees, or after ten minutes,
and until then the messages count as old (`waiting-messages.test.ts`). The first connection
of a process has no other to be compared with. When it is up to 5 seconds off the computer's
clock, the bot follows it at once. When it is further off, the date of Kalshi's answers over
REST, which come from another server, decides between the two (`ClockMeasure.witness` and
`waitOf` in `clock.ts`). If that is nearer to the computer's clock, the bot goes on by the
computer's clock, and messages that have waited at Kalshi from the start count as old. If it
agrees with neither, or there is none, the bot follows the connection after 10 seconds. The
first look waits up to 5 seconds for the first measurement, and until those 10 seconds are
over for one that has no witness yet. After that it makes no difference when
the computer's clock is set back or leaps ahead: the bot's time runs on by the time that
passes, a sleep of the computer included. Kalshi refuses a signature that is more than 30
seconds off, and its refusal says what time it is, so a connection comes about on a
computer whose clock is hours off too. While the two clocks are half a second or more
apart, `status.clockGapMs`, the Bot page, the live log (`clock`) and the server's
`health.json` say so. It costs no order, and nobody has to do anything about it
(`parity-trouble.test.ts`).

**A price with a wrong date.** Each price has two times: the one Kalshi gives it, and the
latest moment by our own clock at which it was surely right (`ts` and `provenTs` in
`packages/core/src/market.ts`). A price that was right later and has a far earlier date
shows that the date before it was wrong (`isMisdated`). The hub then forgets every price
and book and greets its listeners again, so the bot, the jobs and the pages go on with the
right ones at once, and do not wait until the wrong date has passed. A reading of the
official index that claims to be newer than the message that brought it takes the time of
that message.

**A bot whose time is set back.** Without a key, or when Kalshi said nothing in those 5
seconds, the bot goes by the computer's clock until it knows better. When that clock is set
back, or the first measurement shows that it ran ahead, every wait moves back with it:
`clockSetBack` in the trader and in the gateway, and `withoutFuture` for the pause of a
rule. An order keeps its date in the books, because the exchange goes by it. How long ago it
left is worked out by `SentDates` (`apps/bot/src/sent-dates.ts`): for the orders in a minute,
for one without an answer, and for one that waits as long as its rule says. The live log gets
one line, `clock_set_back`. A process that waits for another one's
lease does not go by the end that the lease names alone: a lease that nobody has renewed
for a whole lease time, 90 seconds, has no holder any more, and the waiting process takes
it (`lease_abandoned`). So a lease that a wrong clock dated hours ahead costs 90 seconds.
Whether a start is new is told by its own date in the books (`usedArmedTs` of the run, see
`isNewStart` in `saved.ts`), not by whether it is later than the end of the last run.

**A signal log that no longer ends where the bot left it** ends the run too. The bot puts it
aside and begins a new one: "The signal log".

**A result from months ago.** A bot that was off for a long time can hold a position
whose market Kalshi has moved into its archive. The event then still answers, without its
markets. The bot asks the archive in that case (`resultFinder` in `apps/bot/src/result.ts`)
and books the result as any other.

**A pause of the exchange.** Kalshi pauses trading at set hours. Orders are turned down
then. That ends no run and counts as no error, and the bot trades again by itself when
the pause is over.

**A process that ends.** The mark of a bot on its way back is in `state.json`, so the next
process goes on with it. A place to trade can also start with a stop at the exchange that
the books know nothing of, when a process ended right after its run began. Then the run
that was under way ends, and the next run lifts the stop.

The tests for all of this are in `apps/bot/src/resilience.test.ts`.
