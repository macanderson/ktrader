# The bot

The bot is the only part of ktrader that may place an order. It is a process of
its own (`apps/bot`). It trades one rule on paper. It can trade the same rule on
Kalshi's demo exchange when its own environment allows that. Real money is not
connected in this version.

This page says how it works, what it writes down, how to read gate 4 from its
log and what the tests prove.

## What it does

The process joins the live stream (`packages/live`), runs the engine, and looks
at everything four times a second. One look does this, in this order:

1. Holds the lease, or waits for it. Exactly one process trades at a time.
2. Reads the commands (`control.json`) every five seconds.
3. Takes in what the gateway reported: fills first, then the state of orders.
4. Books results of markets, once no order of that market can still trade.
5. Decides whether a run starts, goes on or ends.
6. Asks the rule (`stepRule`) what it wants on every open market, and passes
   every order through `checkOrder` with the limits.
7. Saves its books with the new orders in them (`state.json`).
8. Adds the new lines to the signal log.
9. Only then sends the orders, cancels and renewals.
10. Writes its status (`status.json`) and, with a database, the run's history.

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

The bot is off until the owner arms it. It never takes a command from the
browser. The web app writes `control.json`, and the bot reads it.

### Settings

All of them are read from the bot's own environment at start. A setting that is
wrong stops the start with exit code 78 and a list of what to fix. With
`NODE_ENV=production`, as in the image for the server, the bot also refuses to
start without the Blob store or without a Kalshi key.

| Setting                                             | Default | Meaning                                                             |
| --------------------------------------------------- | ------- | ------------------------------------------------------------------- |
| `BLOB_READ_WRITE_TOKEN`                             | none    | The web app's Blob store. Needed in production                      |
| `KALSHI_API_KEY_ID`, `KALSHI_PRIVATE_KEY`           | none    | Live prices through the socket. Without them prices are too old     |
| `BOT_ALLOW_DEMO`                                    | off     | `true` lets this process trade on the demo exchange                 |
| `KALSHI_DEMO_API_KEY_ID`, `KALSHI_DEMO_PRIVATE_KEY` | none    | The key for the demo exchange                                       |
| `BOT_ALLOW_LIVE`                                    | off     | `true` is one of the two things real money needs. See "Real money"  |
| `BOT_PAPER_CASH`                                    | 1000    | Dollars that paper books start with before there are money settings |
| `BOT_SHIFT_MINUTES`                                 | none    | 1 to 1440. The process hands over after this long                   |
| `BOT_MAX_ORDER_CONTRACTS`                           | 10      | Ceiling: contracts in one order                                     |
| `BOT_MAX_MARKET_LOSS`                               | 10      | Ceiling: dollars that one market may lose                           |
| `BOT_MAX_OPEN_LOSS`                                 | 25      | Ceiling: dollars that all open positions and orders may lose        |
| `BOT_MAX_DAILY_LOSS`                                | 25      | Ceiling: dollars lost in one day (New York time)                    |
| `BOT_MAX_TOTAL_LOSS`                                | 100     | Ceiling: dollars lost in one run                                    |
| `BOT_MAX_DRAWDOWN`                                  | 100     | Ceiling: dollars that a run may fall from its best point            |
| `BOT_MAX_ORDERS_PER_MINUTE`, `BOT_MAX_OPEN_ORDERS`  | 30, 10  | Ceilings on how busy the bot may be                                 |
| `DATABASE_URL`                                      | none    | With it, runs, orders, fills and the equity curve go to the journal |

The ceilings count on the demo exchange and for real money. On paper the owner's
limits are the only ones, so a smaller ceiling here never overrules the page.

A switch is on with exactly `true`. Any other value that is not empty or `false`
is a mistake, and a mistake never switches something on. `BOT_ALLOW_LIVE` and
`BOT_ALLOW_DEMO` cannot both be set: one process reads the prices of one
exchange.

Without `BLOB_READ_WRITE_TOKEN`, a process on a developer's computer keeps its
documents in `data/documents/` of the repository, which the web app in
development reads too. That folder is git-ignored.

## The documents

All seven live under `bot/<user id>/` in the private store. Shapes are in
`packages/core/src/bot.ts` and `packages/db/src/bot*.ts`.

| Document                       | Written by   | Holds                                                                |
| ------------------------------ | ------------ | -------------------------------------------------------------------- |
| `control.json`                 | the owner    | `BotControl`: on or off, mode, plan, limits, money, the permission   |
| `status.json`                  | the bot      | `BotStatus`: what it is doing, its numbers, why it is stopped        |
| `state.json`                   | the bot      | `BotSaved`: the lease, the books, every order, the log's end         |
| `signals/<first seq>.jsonl`    | the bot      | The signal log, 200 lines to a file                                  |
| `activity.json`                | the bot      | The live log: its newest 500 lines                                   |
| `commands/<year>-<month>.json` | the Bot page | The list of commands: who told the bot what, and the outcome         |
| `own-trades.json`              | the Bot page | What the owner paid when they bought by hand. The bot never reads it |

The list of commands is the page's audit log (`apps/web/app/api/bot/audit.ts`).
The bot never reads it. A command is written there before `control.json` is
changed, and what came of it is added afterwards: done, refused or failed. A
line without an outcome means the answer got lost, so the command may or may
not have arrived. Arm, new limits, new trading settings, the start and the end of the
90-day run and clearing an order are not carried out when they cannot be written down. Disarm and stop are carried out all the same, and the page says
that they are missing from the list.

### Commands

The Bot page calls these functions of `@ktrader/db`. Each one changes
`control.json` and raises its `revision`.

| Function                                                        | What it does                                                                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `armBot(store, viewer, now, forMs, withMoney)`                  | Switches the bot on and gives the permission to trade until `now + forMs`. With no rule chosen, chooses the rule on duty |
| `disarmBot(store, viewer, now)`                                 | Takes the permission back (`armedUntil: 0`). The run ends as `expired`, and what waits is canceled                       |
| `stopBot(store, viewer, now, sells)`                            | Switches the bot off (`enabled: false`). The run ends as `stopped_by_owner`, and what waits is canceled                  |
| `clearBotOrder(store, viewer, now, clientId)`                   | Gives an order without an answer up for lost. See "Orders"                                                               |
| `setBotLimits(store, viewer, now, limits)`                      | New limits. They apply at the next look, also to a run that is under way                                                 |
| `setBotMoney(store, viewer, now, settings, limits, newAccount)` | The paper account, the size of its trades and the limits, as one change. See "Money and trade size"                      |
| `startPaperRun(store, viewer, now)`                             | The frozen plan, the limits and a new paper account of the 90-day run, as one change. See "The 90-day paper run"         |
| `endPaperRun(store, viewer, now)`                               | Ends the 90-day run and goes back to the rule on duty, in a new paper account with the settings of a first arm           |
| `setBotPlan(store, viewer, now, {mode, plan, flattenOnStop})`   | The rule, where to trade it, and whether a stop also sells. A new rule or mode ends the run                              |
| `readBotControl(store, viewer)`                                 | The commands as the bot reads them. A missing or damaged document reads as off                                           |
| `readBotStatus(store, viewer)`                                  | The bot's last status. Null when it never wrote one                                                                      |

After a disarm or a stop the bot holds its positions to the result, unless
`flattenOnStop` is set. It trades again only after a new `armBot`.

Whether a stop also sells is chosen in the stop dialog of the Bot page. The
choice goes into `control.json` in the same change as the stop. It belongs to
that stop: on paper `armBot` sets `flattenOnStop` back to false, so a loss limit
or the end of a permission does not sell later because of it. The choice is there on paper
only. On the demo exchange and with real money the page does not show it, and
`stopBot` leaves the setting as it is. The bot stops in every case.

**The rule on duty** is `learned-odds` bought in every minute that qualifies
(`EVERY_MINUTE` in `packages/core/src/rules/every-minute.ts`, `defaultPlan()` in
`@ktrader/core`), on paper, in a run that does not count. `armBot` writes it into
the plan when the owner has chosen nothing. It also replaces the rule that was on
duty before, `learned-odds` once a window, when that is the plan of a paper run
that does not count. Any other plan that was chosen is never replaced.

### Money and trade size

The strategy decides what to buy, at what price and when. Everything about the
money is the owner's, in "Trading settings" on the Bot page: `BotMoney` in
`packages/core/src/money.ts`, next to the limits in `control.json`.

| Setting    | Meaning                                                                              | At the first arm     |
| ---------- | ------------------------------------------------------------------------------------ | -------------------- |
| `bankroll` | What a new paper account starts with                                                 | $1,000               |
| `sizing`   | By the edge (`kelly`), a share of the account, the same money, or the same contracts | half the Kelly stake |
| `minTrade` | A smaller trade is raised to this                                                    | $10                  |
| `maxTrade` | A larger trade is cut to this. Null for no cap                                       | $250                 |

- **By the edge.** The Kelly stake is the share of the account that grows it
  fastest over time when the odds are right. It is larger the more the odds beat
  the price. What the bot already holds on the same side of the same contract
  comes off the stake, because a rule that buys every minute would otherwise bet
  it many times over. The smallest trade still applies to each of those buys.
- **The account value** is the cash and what was paid for open positions. Sizes
  by the edge and by a share of the account grow and shrink with it.
- **An order that is too large for a limit is made smaller**, to the largest
  whole number of contracts that fits (`fitOrder`). The live log says so. When
  that is worth less than the smallest trade, nothing is sent, and the signal
  log has the reason.
- **New sizes and limits** apply at the bot's next look, also to a run that is
  under way. The page has three presets, Steady, Bold and All in, that fill in
  the form for the account value typed there.
- **A new account** opens when the account value changes or when the owner asks to
  start over. The run ends and the permission is taken back. The next arm opens the
  account once everything the old one holds has its result. The trade record in
  the database stays.

The settings count on paper only, and the size only for a plan that does not count
as proof. The checksum of a counted rule names its size, so there the size in the
rule trades. The rule's size also trades while `money` is null. A new account that is
asked for opens on paper for every plan, also for one that counts.

The first `armBot` on paper writes the values in the table, and `PAPER_LIMITS` in
place of limits that nobody changed. A bot from before there were money settings
takes a document that has them for a damaged one, also when they are null, and goes
off. Such a bot leaves `money` out of its status. Then the page writes none, an arm
takes out those that are there, and the page shows the command that brings the bot to
the commit the web app itself runs.

**Going back to an older version.** An older bot stays off until the page arms it
again. The money settings are lost with that arm, so the next version that knows
them starts with the values in the table, and keeps the paper account there is. An
older web app also takes a document with money settings for a damaged one. So put the
bot back first and arm it from the current web app. Only then put the web app back.
A month's list of commands that has a `money` or a `paper_run` command is damaged to a
web app that does not know them: until the next month it then refuses to arm, to change limits and to clear
an order. Disarming and stopping still work.

`maxTrade` counts the price at the moment of the order. A rule with `maxSlippage` may
pay up to that much more for each contract. The limits count the highest price.

A bot that reads a new account and a new arm at once ends the run and does not start
another, because an arm has to be newer than the end of the last run. So while a run
is on, the page arms the bot only after it has read the last command.

**Buying in turns.** A rule with `every: 60` looks once a minute, counted back from
the close, and may buy again while it holds what it bought before. With 14 to 2
minutes left there are 13 turns. The first look within five
seconds of a turn that shows a price and the odds decides it. After that the turn is
over, also when the order did not fill or the limits refused it. A `cooldown` counts
from the turn that sent an order: the turns before its end are left out, and the live
log says so. One no longer than `every` changes nothing. When the other side
is bought, the exchange sets it off against what is held. The contracts of one window
mostly win or lose together, so the limit for the loss on one market is what caps
them. Such a rule may trade wherever any other rule may: `permission` asks both for
the same.

`permission(control, switches, lastEndTs, now)` in `@ktrader/core` is the one
function that decides whether the bot may open positions. The page can call it
to say what an arm would still need. It answers with one sentence.

### Status

The fields the page needs most:

| Field                                                             | Meaning                                                                                                |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `heartbeatTs`                                                     | Last sign of life. Written at least every 30 seconds. Older than a minute: the bot is gone             |
| `state`                                                           | `off`, `starting`, `running`, `stopping`, `halted`                                                     |
| `note`                                                            | One plain sentence: what it is doing, or why it stopped                                                |
| `stopReason`                                                      | Why the last run ended. Null while it runs                                                             |
| `problem`                                                         | Why no new position would be opened right now, although the bot may trade. Null when fine              |
| `revision`                                                        | The revision of the commands it has read. Behind the page's: the command has not arrived               |
| `turns`                                                           | Its newest decisions as numbers, bought or not. Missing from an older bot                              |
| `mode`, `liveAllowed`                                             | Where it trades, and whether the process was started with `BOT_ALLOW_LIVE=true`                        |
| `limits`                                                          | The limits in force. See "Limits and stops"                                                            |
| `cash`, `atRisk`, `pnlToday`, `pnlTotal`, `feesTotal`, `drawdown` | Micro-dollars. With `limits` they give the distance to every stop                                      |
| `money`                                                           | The money settings in force. Null when the size in the rule trades. Missing from an older bot          |
| `paperOpenedTs`                                                   | `openedTs` of the paper account it trades with, 0 when nobody asked for one. Missing from an older bot |
| `prices`                                                          | Which exchange the prices come from, and when the newest one was quoted                                |
| `openOrders`, `positions`                                         | As the books have them                                                                                 |
| `rule`                                                            | `{checksum, counted}` of the run. Null before the first run                                            |
| `shift`                                                           | `{holder, startedTs, endsTs, leaseUntil}` of the process that trades                                   |
| `signals`                                                         | `{seq, hash}`: the end of the signal log as far as it is in the store                                  |

`halted` means the bot stopped itself and wants the owner to look: a loss limit,
books that do not match the exchange, an order whose fate nobody can find out,
a signal log that was changed, or saved books it cannot read.

## Permission, runs and the frozen rule

A run starts when the bot is enabled, has a plan of the kind `rule`, and holds a
permission that is in force: `armedUntil` is ahead, `armedTs` is not in the
future, and the permission is newer than the end of the last run. A run that
ended, for whatever reason, is never taken up again by the permission it ended
under. The owner arms again.

A permission lasts 31 days at most on paper and on the demo exchange, and 7
days at most for real money.

**A run that counts.** A plan with `counted: true` carries the checksum of the
rule that was frozen (`ruleChecksum(rule)`, for example
`r1-0847eec978deb71d3b1611a67156` for the rule on duty and
`r1-1b6d588ca912fe0f84f8644cd82d` for `learned-odds` once a window). The checksum names what
the rule decides as this version of the code trades it: the rule is run on 240
made-up markets and its answers are hashed. The bot refuses to start a counted
run when the plan's checksum differs from the one its own code computes, and it
ends a run when the plan's rule changes under it. So a result that counts was
made by the rule that was frozen, and by nothing else. The checksum is in the
`run` line of the signal log and in `status.rule`.

A plan of the kind `playbook` is refused: this bot trades one rule.

### The 90-day paper run

The Bot page can start one long run on paper that is judged by lines nobody moves
while it is on. The owner chose the lines. They are in
`packages/core/src/go-live/paper-run.ts`, with the plan, the limits and the function
that judges the run (`judgePaperRun`).

|         |                                                                         |
| ------- | ----------------------------------------------------------------------- |
| Rule    | The rule on duty with 100 contracts in each order, as a run that counts |
| Account | A new paper account with $10,000                                        |
| Passes  | With a profit of $2,554 or more after 90 days                           |
| Stops   | At a fall of $3,609 from its best point                                 |

- **The stop line decides, and nothing else.** The account is larger than the stop
  line and all that can be open at once, so the cash never runs out first. The limit
  for one market is $1,300, which fits 13 buys of 100 contracts at any price. The
  limits for the day, for everything open and for the whole run are the size of the account.
- **Starting and ending.** Both open a new paper account, end the run under way and
  take the permission back. The 90 days count from the start, not from the first arm.
  Days without a permission count too.
- **The permission lasts 31 days at most**, so the owner arms again at least twice more.
  An arm that comes before the last one runs out changes nothing: the same run goes
  on. When it comes later, the bot starts another run in its history, and the profit,
  the fees and the best point of the account go on where they were. Any other run
  starts its books anew with each arm.
- **It comes to rest just before the stop line.** An order that could take the fall past
  $3,609 is refused. A rule that counts keeps its size, so the order is not made
  smaller. With less than $100 left the bot buys only what is cheap enough to fit. When
  not even 100 contracts at the lowest price fit, the run counts as stopped, and
  the bot switches itself off.
- **After 90 days** the bot ends the run by itself. What it still holds goes to the
  result, and that can still change whether the run passed.
- **A run that is over is never armed again.** The page refuses it, and a bot that is
  armed all the same ends the run at once. The owner ends it on the page first.
- **While it is on**, the page changes neither the limits nor the trading settings.
- **An older bot** would trade the plan in the account there is. So the page starts the
  run only with a bot that names its account in `paperOpenedTs`, and shows the
  command that updates it.

## The Bot page

The status and its numbers stay at the top. Below it one of three tabs is open,
and the address keeps which one (`?tab=history`).

| Tab     | Holds                                                                                                           |
| ------- | --------------------------------------------------------------------------------------------------------------- |
| Live    | The contract that trades now: the call, what is held, what waits, every decision so far                         |
| History | What is over: the trade record, profit, orders, the signal log, the live log, commands                          |
| Setup   | What the owner decides: the 90-day run, the trading settings, the rule and the limits, and how far each stop is |

**Two answers stand side by side on the Live tab.** The big words follow the
bot's rule on the prices that this browser reads, a few times a second
(`readingNow` in `packages/core/src/sim/turn-reading.ts`). They say "Buy" only
while the rule buys and the price is no older than two seconds. The sentence below
them is what the bot itself decided. The two can differ: the bot decides once a
minute, on its own prices and inside its limits.

**The bot's decisions** come from two places, joined by `decisionsOf` in
`packages/core/src/records/decisions.ts`. `status.turns` has each of the last
turns as numbers, with the reason where nothing was bought. The signal log has
the buys and what was filled. A bot from before `status.turns` tells only what it
buys, and the page then shows the command that updates it.

**Prices of another contract are never mixed in.** Practice prices carry another
ticker, so on `?practice` the Live tab says that it has no live prices.

**The alert** is a choice of this device (`botAlerts` in the settings). It plays a
sound at every new buy of the bot, and shows a notification while the owner looks
elsewhere. The page has to stay open. `apps/web/worker/beat.worker.ts` keeps it asking
while it is hidden, because a browser slows down the timers of a hidden page.

**The owner's own price** is a note beside the bot's trade. The form is on the Live
tab once the bot has bought, and the list of newest trades compares the two. Nothing
is sent to an exchange.

## The trade record

The Bot page shows wins, losses, streaks, money traded and what became of the
orders, for every run in the bot's mode or for the newest one. One trade is one
contract market, however many orders and runs went into it. The database adds up
the fills of each market (`listTradeTallies`) and joins the result from the
journal. `packages/core/src/records/bot-trades.ts` works out every figure from
that, after fees. A trade without a result counts as waiting and is in no other
figure. The break-even win rate is the share of trades that has to win for wins and
losses of the average size to cancel out. The newest 5,000 lines are read, one for
each market of a run.

## Limits and stops

Every order passes `checkOrder` of `packages/core/src/risk` before it is saved.
On paper the limits are `control.limits`. Anywhere else they are the stricter of
those and the ceilings in the bot's environment, value by value. `checkOrder` looks at the size, the worst loss of
the market, of everything open, of the day and of the run, the fall from the
best point, the age of the quote, the time to the close, and how many orders
are open and were sent in the last minute. It counts orders that wait and
orders whose fate is unknown at their full size.

A refused order is not sent. The signal is still written to the log, once per
market, side and reason, with `order: null` and the reason in `refused`. A rule
that buys in turns decides anew in each turn, so there it is once per turn.

A sale of what is held that is refused, or that nobody bids for, has no line in
the signal log, because it is no signal. The live log says it once for each
reason, and `unsold` in the status says it until a sale goes out. It is not in
`problem`, because the bot may go on buying.

At every look the bot also asks `lossStop`: the loss of the day, the loss of
the run and the fall from the best point. When one of them is reached the run
ends, waiting orders are canceled, the gateway is halted, and the bot switches
itself off. The status says `halted` and which limit it was.

A trade counts on the New York day it traded, a result on the day it was booked.
Fills can be reported late and in another order than they traded, and what a sale
made depends on what was held at that moment. So `recordFill` keeps the fills of
each market (`trades` in the books) and plays them again in the order they traded.
The profit of each day is then the same in whatever order the fills are booked. The
fills are forgotten together with their market. Books that an older bot saved come
without them. For such a market the order counts from the next fill on.

The loss of a day counts across runs. A run that starts after a loss on the
same day starts that far below its best point, so arming again does not buy a
second daily limit. `pnlTotal` in the status counts that way too. `pnlRun` is the
profit of the run alone, and the page shows that one as "This run".

**What counts to which run.** What an ended run still holds stays in the account when
the bot is armed again before the result is in. The live log says so when the new run
starts. The profit and the fees of a run come from its own orders alone: a result
counts to the run that bought, also when that run is over by then. Its row and its
curve in the history get it. When a later run sells what an earlier one bought, the
later one gets the price of its sale and the earlier one the result, so the two add up
to what the account made. `state.json` keeps what each run has traded in `shares`
until the result is in. The stops do not look at this: `pnlTotal`, the loss of the day
and the fall from the best point count everything the account books.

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
- An order without an answer for 15 seconds is `unknown`. If its fate is still
  unknown two minutes after its last chance to trade, the run ends
  (`unknown_order`) and the status says `halted`. The order stays in the books
  as open. Arming again does not help while it is there: the new run ends at
  once for the same reason. On paper, a restart of the process ends the order.
  On an exchange the gateway keeps asking, and writes the order off once the
  exchange's lists prove that it never arrived.
- The owner can also clear such an order on the Bot page ("Clear this order",
  below the waiting orders). Look at the exchange first. The page writes the
  order's id into `clearedOrders` in `control.json`. The bot then counts the
  order as over, with a line in the signal log, and can be armed again. It goes
  by its own books: it clears only an order without an answer, two minutes after
  its last chance to trade, and only once the run has ended. It sends nothing to
  the exchange. The id stays used, and a trade that turns up later is still
  booked.
- On an exchange, the books are compared with the exchange's positions every 30
  seconds. A difference that is still there at the next comparison ends the run
  (`position_mismatch`).

**Saved books that cannot be read.** Books saved without `settled` or `peak`,
or with an order without `booked` or `mayHaveClosed`, are refused. The bot does
not take the lease, trades nothing, and says so in its log and in
`status.problem`, for example: `The saved books have no "peak". The bot does
not trade on books it cannot read.` Nothing repairs this by itself. The owner
looks at `state.json`, and removes it only when no order and no position is
open anywhere.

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
  has run out, 90 seconds at most after the last save.
- Every save is a compare-and-swap. A process whose save fails because somebody
  else wrote in between has lost the lease. It drops its gateway and sends
  nothing more.
- A save that gets no answer may have arrived all the same. The process
  remembers the hash of every such save. When the next one meets a version that
  is one of these, it is the process's own, and the save is made again on top.

A run goes on across shifts: the same run id, the same books, the same log.

An update on the server is such a handover too. The new version starts next to
the old one and waits, and then the old one is told to stop.
`src/handover.test.ts` plays days on which shifts start late, twice or not at
all, and die: never two traders, no order lost or sent twice, one unbroken log.

On paper, an order that waited ends with the process that placed it, because
the paper exchange lives inside that process. The next shift sees it as
canceled and the rule places a new one.

## The signal log

Every line is one JSON object: `{seq, prev, hash, line}`. `seq` counts from 1
without gaps. `prev` is the hash of the line before, 64 zeros for the first.
`hash` is the SHA-256 of `seq`, `prev` and the line's text with its keys in a
fixed order. So a line cannot be changed, removed or moved without breaking
every line after it.

| Line     | Written                                             | Holds                                                                     |
| -------- | --------------------------------------------------- | ------------------------------------------------------------------------- |
| `run`    | when a run starts                                   | run id, mode, the rule's checksum, whether the run counts, the limits     |
| `signal` | when the rule wants to buy, before the order leaves | market, side, the rule's reason, the quote, the book, the odds, the order |
| `limits` | when the limits change during a run                 | run id, the limits from here on                                           |
| `fill`   | for every fill of a signal's order                  | price, size, fee, maker or taker, the exchange's time                     |
| `order`  | when a signal's order is over                       | how it ended and how much filled                                          |
| `quote`  | 1, 3 and 5 minutes after a signal                   | the quote at that moment, or why there was none                           |
| `stop`   | when a run ends                                     | the reason and a sentence                                                 |

A `fill` line can come after the `order` line of its order, when the exchange tells
of a trade late. A quote more than five seconds older than its moment is not written
down: the line then says that the newest price was too old.

A program that does not know a kind of line takes the line for a damaged one. So when
a new kind is added, the web app is updated before the bot.

**Before the result.** A `signal` line is dated before its market closes, and
it is in the store before its order is sent. The checker refuses a signal dated
at or after its close. The bot has no signal for a market whose result is
known.

**Checking it.** `checkSignalLog(store, viewer, expected?)` reads every line
and proves the chain. With `expected` set to `status.signals` it also proves
that the log ends where the bot says it ends, which is what finds lines cut off
at the end. It answers `{ok, count, head, at, problem}`: `at` is the number of
the first wrong line, and `problem` is one sentence.

**When the log was changed under the bot.** The bot adds lines only to the
chain it knows. A log that no longer ends where the bot left it ends the run
(`too_many_errors`), with the number of the line in the note.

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
- `after`: the middle of the spread 1, 3 and 5 minutes later.
- `gain3m`: `after[180000] - paidWithFee`. This is gate 4 for one signal. Above
  zero, the contract was worth more three minutes later than it cost.

To read the gate for a run: take the signals of that run (between its `run` and
`stop` lines), leave out those where `gain3m` is null, and look at the mean of
`gain3m` weighted by `filledQty`, and at how many signals there are. A `gain3m`
of 425 means 4.25 cents per contract.

`gain3m` is null when nothing filled, or when there was no price to see three
minutes later. The `quote` line then says why: the market had closed, the bot
was not looking at that moment (a restart), the newest price was too old, or
there was no bid or no ask.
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

So a paper fill is never better than the true price. It can still be better
than a real fill would have been: a real order moves the market, and the paper
order does not. That is what the demo exchange and, later, small real sizes are
for.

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

Real money is not connected. `apps/bot/src/venues.ts` is the only place that
makes a gateway, and for the mode `live` it throws. No code path in this
version makes a `KalshiGateway` in live mode.

The rules for the day it is connected are already in force and tested:

- The process must be started with `BOT_ALLOW_LIVE=true`.
- The plan must count and carry its checksum.
- The owner must have armed it freshly: a permission of 7 days at most, not
  run out, not dated in the future, and newer than the end of the last run.

With all three, the bot of today answers: `This version of the bot does not
trade with real money. It trades on paper and on the demo exchange.`

## Tests

```bash
pnpm --filter bot test                  # everything, with 40 seeds of the simulation
SIM_SEEDS=3000 pnpm --filter bot test   # the simulation with many seeds
```

| File                              | What it proves                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `trader.test.ts`                  | The paper bot: arming, limits, save then log then send, stops, results, the quotes after a signal, counted runs   |
| `guards.test.ts`                  | Real money refused, restart, handover, a lost lease, an order nobody can find, the log and its checker, bad books |
| `turn-trace.test.ts`              | The live log: every turn told once, missed turns, refusals                                                        |
| `safety.test.ts`                  | New code, a broken log or database, results and trades that come late, changed limits, saves without an answer    |
| `activity.test.ts`                | Saving the live log: how often, two processes, a store that fails, nothing secret in a line                       |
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
  prices grow old, and above `maxQuoteAgeMs` (2 seconds by default) the order is
  refused. The refusal is in the log.
- **A wrong clock on the bot's computer** does not change the age of a quote or of
  the official Bitcoin index. The bot dates Kalshi's messages by its own clock:
  what comes after the answer to a question left Kalshi after the question left the
  bot. The age is never younger than that proves, and it can come out older by about
  the time a ping takes there and back. When somebody sets the clock back, no price
  and no index reading counts until Kalshi answers again, about a second later. The
  bot's own estimate of the index starts over then too. It is not used while nobody can
  tell how far the two clocks are apart, as on a line that takes over half a second. When
  the two clocks differ by a second or more, the log says so once, and so does the
  live log on the Bot page. Set the clock right then. The time to a market's close
  is still measured with it. A rule that looks at past prices of a contract or at big
  orders finds them by Kalshi's time, so with a wrong clock it looks at a moment that
  is off by as much. On paper a trade fills a waiting order when it is newer than the
  order, and that compares the two clocks too: paper results from a wrong clock can be
  too good or too bad.
- **Without a Kalshi key** the hub reads prices once a second. When Kalshi
  answers slowly they are too old for the limits, and the order is refused.
- **Operations on the store.** A running bot saves about twice a minute when
  nothing happens, and once per look in which something does. Reading the
  commands every five seconds is about 17,000 reads a day.
- **The status after a stop by the gateway.** If the gateway comes up already
  halted, a run that is under way stays `running` with `problem` set, and no
  new position is opened until the owner arms again.
- **One rule.** Playbook plans are refused.
- **On a server** it is one process (`docs/bot-on-aws.md`). A broken machine
  stops the bot until AWS or the owner starts it again. Shifts work too, in a
  function that runs for a set time. The bot is never part of the web app.
- **A cleared order on the demo exchange.** The gateway keeps the market of a
  lost order closed for new orders until it has forgotten that order.
