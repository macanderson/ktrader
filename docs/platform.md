# The platform

ktrader is becoming a paid product for many customers. This document is the design that every part of it
is built against. `docs/architecture.md` describes what runs today, for one owner. Where the two differ, the
platform is not built yet at that point.

The types named here live in `packages/core/src/platform` and the tables in `packages/db/src/schema.ts`. Those
files are the source of truth for exact fields. This document is the source of truth for what they mean.

This repository is public. What does not belong in it is listed under "The code".

## The owner's answers

Mac Anderson, the owner, decided these on 28 December 2026, and D5 on 29 December 2026. A lane builds on them and
does not reopen them.

| Decision           | Answer                                                                                                                                                                                                                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1 Launch path     | Build everything now on practice data. Signals open when Kalshi and every price source consent in writing and counsel confirms ktrader's position under the CFTC adviser rules. Bots open when counsel confirms that any adviser registration is in place. Profit share opens when counsel approves its terms                                                       |
| D2 Trading access  | The customer makes a Kalshi key with only the `read` and `write::trade` scopes, locked to one numbered subaccount where their Kalshi tier allows it. ktrader stores it encrypted                                                                                                                                                                                    |
| D3 Profit share    | Every contract type can have its own percentage, or none. Prices are set at the most detailed level. Each contract type has its own running total and its own statement, and a loss in one does not lower the fee of another                                                                                                                                        |
| D4 What people buy | Three purchases for each contract type, each needing the one before it: signals, then bot trading, then a bot trading strategy. A contract type can have several strategies, each with its own price. A customer's own private rule needs signals and bot trading, and no strategy. A marketplace for customers' strategies comes later, on the same package format |
| D5 Sign-in         | Customers sign in with Auth0. Users, accounts and members stay in the ktrader Postgres database, which runs on our own server. See [ADR 0006](adr/0006-use-auth0-to-sign-customers-in.md)                                                                                                                                                                           |
| D6 Payments        | Stripe Billing for cards, subscriptions and invoices, with ktrader's own catalog, access grants and profit statements                                                                                                                                                                                                                                               |
| D7 Sale rule       | Nothing goes on sale until its recorded live signals cover at least 30 trading days and the low end of the 95% range of profit after fees is above zero                                                                                                                                                                                                             |
| D8 The code        | `macanderson/ktrader` stays public. ktrader's models and strategies move to a private repository that publishes a private package                                                                                                                                                                                                                                   |

## 1. Two halves

**Market work is done once and is the same for everybody.** Reading Kalshi and the price sources, working out odds,
making signals and recording how they turned out does not depend on who is a customer. Its tables have no
`account_id`.

**Customer work is separate for each account.** Access, bills, keys, bots, orders and statements belong to one
account. Every row carries `account_id`.

The halves meet in one place: a signal goes to the accounts that may have it. Nothing flows back. Market work never
reads a customer's row.

## 2. Parts

```mermaid
flowchart LR
  K[Kalshi] --> engine
  X[Price sources] --> engine
  subgraph aws["AWS us-east-2, ktrader's own account"]
    engine["apps/engine<br/>one active, one waiting"]
    valkey[("Valkey<br/>live messages")]
    stream["apps/stream<br/>server-sent events"]
    bot["apps/bot<br/>workers, many bots each"]
    lock["Lock for<br/>customers' keys"]
  end
  subgraph vercel["Vercel"]
    web["apps/web<br/>pages, sign-in, checkout, admin"]
  end
  pg[("Our own Postgres<br/>the record")]
  engine -->|first saves each signal| pg
  engine -->|then publishes it| valkey
  valkey --> stream
  valkey --> bot
  stream -->|signals they pay for| browser[Customer's browser]
  browser <--> web
  web <--> pg
  web <-->|cards, invoices| stripe[Stripe]
  web -->|public half: lock only| lock
  bot -->|private half: open| lock
  bot <--> pg
  stream -->|grants, missed signals| pg
  bot -->|orders, each with its customer's key| K
```

| Part            | Where         | What it does                                                                                                                                        |
| --------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web`      | Vercel        | Pages, sign-in, checkout and admin. It never holds a key that can trade: it encrypts a customer's key as it arrives and cannot decrypt it           |
| `apps/engine`   | AWS           | Reads Kalshi and the price sources once, runs every contract type's model, saves each signal to Postgres, then publishes it                         |
| `apps/stream`   | AWS           | Sends each signed-in customer the signals they pay for, as server-sent events. The only part on AWS that takes connections from the internet        |
| `apps/bot`      | AWS           | A group of workers. Each worker runs many bots, with one isolated trader for each bot. The only part that places orders                             |
| `apps/recorder` | AWS or Vercel | Records order books, trades and the index, as today. It has its own stack and is not part of the customer half                                      |
| Postgres        | AWS           | The record of everything that matters                                                                                                               |
| Valkey          | AWS           | An in-memory message store for live messages. It can be emptied at any moment without losing anything, because what it carries is in Postgres first |

Everything on AWS runs in us-east-2, in the owner's own ktrader account and never in an Oxagen account. `infra`
holds the setup as code. The owner deploys it.

**Save, then publish.** A signal is in Postgres before anybody hears of it. A part that starts, reconnects or
finds Valkey empty reads Postgres and goes on from there. Saving the same signal twice changes nothing.

## 3. Contract types and strategies

A **contract type** is one folder with code plus one catalog row. It says which Kalshi series it covers, how to
read their tickers, which sources it uses and which model makes the odds. The first two are `btc-15m` and
`btc-hourly`. Nothing outside a contract type's folder may name a series: a new contract type is a new
folder and a new row, and no other file changes.

A **strategy** decides which of the model's odds become signals. One contract type can have several. A strategy is
data, never code: a `StrategyPackage` holds an id, a version, a name, its contract type, its publisher, the model
version it was made for, a `Rule` and a checksum. This makes it portable:

- It can be exported, checked with `strategyProblem` and installed without running anything it brings along.
- A published version never changes. A change is a new version.
- The publisher is ktrader or an account. ktrader's strategies and a later marketplace use the same format. The
  marketplace itself is not part of this build.

A contract type makes one model for all its strategies. The model answers with one board, which holds the odds, and
the signals of every strategy. Each signal names its strategy, the version and the checksum. A model follows the
rules of `packages/core`: time and inputs are arguments, so the same inputs always give the same signals.

## 4. Products and prices

Products and prices are data. Selling something new needs no code.

- A **product** is a list of grants. A grant names a feature (`signals`, `bot` or `strategy`), a contract type and,
  for `strategy` only, the strategy. A bundle is a product with more grants.
- A **price** belongs to one product. It is flat, a profit share, or both, for a month or a year.
- A published price never changes. A new price is a new row, and customers keep the price they bought.

The three purchases of one contract type build on each other:

| Purchase    | What it gives                                                              | What it needs first     |
| ----------- | -------------------------------------------------------------------------- | ----------------------- |
| Signals     | Every signal that ktrader publishes for the contract type                  | Nothing                 |
| Bot trading | A bot for the contract type. It can trade the customer's own private rules | Signals                 |
| Strategy    | The customer's bot may trade the signals of that one ktrader strategy      | Signals and bot trading |

A bot therefore trades one of two things: a ktrader strategy, at a version, or a private rule of its customer.
Both count towards the profit share of the contract type. `purchaseProblem` says in a sentence what is missing. The
grants inside a bundle count for that bundle.

**The sale rule.** Each strategy is measured alone, by its own recorded live signals (D7). The rule's numbers are
data, because the owner may change them. A contract type's signals and bot trading go on sale once at least one of
its ktrader strategies passes. Customers only ever get the signals of strategies that pass. `saleCheck`
answers with every reason why something may not be sold yet. It is possible that nothing passes at first.

## 5. Access

`isAllowed(grants, request, now)` in `packages/core/src/platform/access.ts` is the only rule. The web app, the
stream and the bots all call it. No other code decides who may have what.

- A request names a feature, a contract type and, for a strategy, the strategy.
- The order of the three purchases holds at every check, not only at checkout. A `bot` grant counts only beside a
  live `signals` grant for the same contract type, and a `strategy` grant only beside both.
- A grant comes from a paid subscription or from an operator, a person who runs ktrader. Both kinds follow the same
  rules. A grant has a start and may have an end.

## 6. Accounts

`docs/tenants.md` says how the web app keeps them apart. The customer is an **account** with one or more members, so a team can come later without moving data. The owner is
one more account.

- Every customer row carries `account_id`. Postgres row-level security refuses the rows of another account, even
  when a query forgets its filter.
- The account comes from the session, never from an address or a request body.
- `withAccount(viewer, work)` is the way to customer rows. `withOperator(operator, reason, work)` is the only way across
  accounts, and it writes to the audit log.
- Tables from before the platform also have `user_id`. It stays until the owner's data has moved to an account.

## 7. Signals

Signals are the same for every subscriber. They never depend on a customer's balance, positions or settings.
Sizing happens in the customer's bot or browser.

This is a design rule with a legal reason: the publisher exemption in CFTC Rule 4.14(a)(9) is about advice that is not
made for one person. Whether it covers ktrader is for counsel to confirm (see "Launch gates").

A signal is never edited or deleted. It has a time when it ends, and its result is a row of its own.

## 8. Bots and thin markets

These markets are small. If every bot buys at once, the price moves and nobody has an edge.

- Each signal has a **capacity**: how many contracts the order book can take before the edge is gone.
- One allocator, `allocate`, splits that capacity between the accounts that want it. Everybody gets an equal share, up to what
  they asked for. What is left is shared out again. It counts in hundredths of a contract, as orders do. The last
  hundredths go out in an order that changes from signal to signal.
- Several bots of one account share that account's part, so more bots do not mean a bigger share.
- The owner's own bot is one more account, with no priority.
- When typical shares get too small, the catalog stops selling bot places for that contract type or strategy. What
  counts as too small is a setting, not a constant in code.

**A customer's key.** The customer makes it at Kalshi with only the `read` and `write::trade` scopes, so it cannot
move money out. Where their Kalshi tier has numbered subaccounts, the key is locked to one. ktrader refuses a key that can
do more. The key is locked with the public half of a pair of keys, with the account and the connection bound in, so it opens for
that account and connection only. The web app can lock and not open. Only the bot's server has the other half. What is built
of this, and for whom: `docs/tenants.md`, "A person's own Kalshi key".

**A customer's order** that opens or adds to a position needs all of these at the same time:

1. That customer's own key.
2. That customer's own arm, which runs out by itself.
3. An open bots gate.
4. Access to what the bot trades, under "Access".
5. Every limit in `packages/core/src/risk`, as for the owner's bot today.

An order that can only make a position smaller needs the key and the limits, not the other three. Otherwise a customer
could be left holding something that nobody may sell.

## 9. Money

ktrader never holds or moves a customer's funds at Kalshi. Cards are charged through Stripe. Prices, sizes and
cash stay integers, with the units in `packages/core/src/units.ts`.

**The profit share** is optional at every level. A rate is in basis points (1/100 of a percent):

| Where the rate is set | A number                            | 0        | Empty                         |
| --------------------- | ----------------------------------- | -------- | ----------------------------- |
| Bot trading price     | The rate for the contract type      | No share | No share                      |
| Strategy price        | The rate for this strategy's trades | No share | The rate of the contract type |

A customer's own rule uses the rate of the contract type.

Each account has one **profit group** for each contract type. It keeps a running total of net profit and the
high-water mark, which is the highest that this total has been at the end of any month. Once a month `closeProfitMonth` closes it:

1. Net profit is trade profit, minus Kalshi's fees, plus corrections, over all bots and strategies of the contract type,
   losses included. The month's flat fees for bot trading and strategies are taken off. The signals fee is not.
2. The new total is the old total plus the net profit. Only what lies above the high-water mark is billed, so a loss
   has to be earned back first.
3. The rate is the average of the rates in play, weighted by profit and counting only the parts that made one.
4. The fee is rounded down to the cent, once, at the end. The high-water mark moves up to the new total.

Only closed trades count. An open position counts in the month it closes. Deposits and withdrawals are no part of
it. A final statement never changes: a later correction goes into a later month.

**Contract types never offset each other.** Suppose a customer makes $100 in one contract type and loses $150 in
another. They are down $50 and still get a bill for a share of the $100. The terms, the checkout and the statement
must say so plainly.

## 10. Unpaid bills

A failed payment starts a grace period, and access goes on during it. Its length is a setting, not a constant in
code. When it ends:

- Signals stop.
- A bot opens nothing new. It keeps managing and closing what it holds, for as long as it holds something.

The same happens when a paid period runs out after a cancellation, when an operator ends a grant and when the bots
gate closes. A customer who stops the bot themselves decides whether it sells what it holds.

## 11. Source rights

A table records, for each data source, what ktrader may use it for, until when, and which document says so:

| Use        | Meaning                                                          |
| ---------- | ---------------------------------------------------------------- |
| `internal` | ktrader's own work: models, tests, records                       |
| `derived`  | Numbers worked out from the data may go to customers: odds, edge |
| `display`  | The data itself may be shown to customers                        |

Each use is a right of its own. No row means no. Code asks `rightsProblem` and refuses to put a contract type on sale, or
to send a field to a customer, without the right.

Until a source has given `derived` or `display` rights, its data and what is made from it are for the owner alone, and
customers get practice data. Some sources are ruled out for good, whatever the table
says: `AGENTS.md` lists them under "Price sources".

## 12. Launch gates

Three switches, all off by default:

| Gate         | What stays shut without it                 | What opens it                                                                                                                     |
| ------------ | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Signals      | Real signals and market data for customers | Written consent from Kalshi and every price source, and counsel's confirmation of ktrader's position under the CFTC adviser rules |
| Bots         | Any order for a customer with real money   | Counsel's confirmation that any adviser registration is in place                                                                  |
| Profit share | Any profit share on a bill                 | Counsel's approval of its terms                                                                                                   |

A gate opens only with a row that names its evidence, and only by an operator who has just signed in again. The
evidence itself stays in the private data repository. The server checks the gates each time. A hidden button is not a
gate.

Before a gate opens, its part runs on practice data: made-up markets and the stand-in exchange. A gate, a source
right and the sale rule are separate checks, and all of them must pass.

The gates are for customers. The owner's own bot follows the rules in `docs/architecture.md`.

## 13. Performance numbers

Any backtest or paper result shown to a customer or in public carries the notice of CFTC Rule 4.41 for simulated results right beside it. That holds for
a page, an email, an image and a post. A notice on another page or behind a link is not enough. On a page, the numbers and
the notice are one component, so that nobody can show one without the other. Every performance number says whether it
comes from a backtest, from paper trading or from real fills.

## 14. The code

`macanderson/ktrader` stays public. Anybody may read how the app, the bot, the limits and the billing work. What customers pay
for is developed elsewhere:

| Repository                      | What it holds                                                                                                              |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `macanderson/ktrader`           | Everything else. `packages/contracts` holds the registry, the loader and one sample contract type with one sample strategy |
| `macanderson/ktrader-contracts` | Private. ktrader's contract types, models and strategies, published as `@macanderson/ktrader-contracts`                    |
| `macanderson/ktrader-data`      | Private. Research data and results, permissions, legal questions and customer matters                                      |

- No new paid model or strategy is added to this repository.
- The private package has the same shape as the sample. The engine and the bot load it by name from a setting. The engine
  refuses to start when a named package is missing. The bot trades on, and a strategy that needs the package buys nothing
  and says why (`docs/bot.md`, "Strategies that go by a package").
- The web app and the stream never load it. They read names and versions from Postgres. A customer can read a
  strategy's name and version, never its rule.
- The public repository installs, builds and passes CI without the package and without a token for it. The
  private repository's release adds the package, at an exact version, on top of the public engine and bot
  images.
- Rules that were already published stay visible in this repository's git history. What customers pay for is the
  live feed, the record, the hosted bot and the strategies made from now on.

**Treat every design document here as public.** Never put these into this repository, a pull request or a CI log:
customers' data, keys, AWS account numbers, prices before they are on sale, legal advice, or a security weakness
that is still open.

## Packages

`AGENTS.md` has one row for every app and package. This table says what the new ones may import. Lint enforces it from
`packages/eslint-config/boundaries.js`.

| Package                      | Owns                                                                                  | May import                                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `packages/core/src/platform` | The shared types, access, prices, profit share, allocation, sale rule, source rights  | nothing outside core                                                                                               |
| `packages/contracts`         | The registry and loader of contract types, and the sample                             | core, kalshi, feeds                                                                                                |
| `packages/billing`           | Stripe: checkout, subscriptions, invoices, events                                     | core, db                                                                                                           |
| `packages/vault`             | Customers' Kalshi keys. Encrypting and decrypting are separate entry points           | core, db, kalshi                                                                                                   |
| `packages/platform-tests`    | Tests that need several parts at once                                                 | anything. Nothing imports it                                                                                       |
| `apps/engine`                | Market work                                                                           | core, contracts, kalshi, feeds, live, db                                                                           |
| `apps/stream`                | Signals to browsers                                                                   | core, db                                                                                                           |
| `apps/bot`                   | Trading                                                                               | core, contracts, kalshi, live, db, vault. Today's bot also needs feeds, until it takes its signals from the engine |
| `infra`                      | The AWS setup. A project of its own with its own lockfile, outside the pnpm workspace | nothing from the workspace                                                                                         |

Only `apps/bot` may import the order gateway or the part of `packages/vault` that decrypts.

## Tables

All are in the `ktrader` schema. Rows marked "account" carry `account_id` and have row-level security.

| Group            | Tables                                                                                                                           | Whose                                        |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Customers        | `accounts`, `members`, `consents`, `audit_log`                                                                                   | account                                      |
| Catalog          | `products`, `product_grants`, `prices`, `strategy_packages`                                                                      | everyone, except an account's own strategies |
| Access and bills | `subscriptions`, `subscription_items`, `access_grants`                                                                           | account                                      |
| Payment events   | `billing_events`                                                                                                                 | ktrader                                      |
| Permission       | `source_rights`, `launch_gates`, `contract_type_state`, `strategy_state`                                                         | ktrader                                      |
| Market work      | `signals`, `signal_results`                                                                                                      | everyone who may have them                   |
| Bots             | `trading_connections`, `bots`, `bot_state`, `bot_status`, `bot_control`, `bot_signal_log`, and the order, fill and equity tables | account                                      |
| Profit share     | `profit_groups`, `profit_statements`, `statement_parts`, `statement_trades`, `statement_adjustments`                             | account                                      |

Consents, the audit log and signals are only ever added to. A published price, a published strategy version and
a final statement never change. The database itself refuses.
