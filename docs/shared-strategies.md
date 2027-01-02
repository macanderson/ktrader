# Strategies that are shared with users

The super user chooses which strategies somebody else may trade. Read this before you touch sharing, the page `/shared`, or the
process that runs a user's bot. [tenants.md](tenants.md) says who is who. "Published" means the catalog: a version that may be
chosen. "Shared" means that users have it.

## What holds

- **Nothing is shared until the super user shares it.** A version without a row in `strategy_offers` is off. A new version has
  none, so it is off, and it never takes the place of a shared one.
- **A share is for one version and its rule.** The offer keeps the rule as it was. A saved rule gets the id `own-<hash>@1`, so a
  changed rule is another one and is not shared.
- **A user sees words and results, never the rule.** Postgres lets the role of a tenant read every column of an offer but `rule`. Only
  the server copies it, into the plan of that user's own bot. Ids are made for each user with the server's key (`sharedIdOf`), so nobody can
  compare them or find the version in the public catalog, and one that was guessed gets the same answer as one that is not shared: 404 `not_shared`.
- **Every start asks again** whether the strategy is shared with this user: the page, the agent, the command line and the API
  end in `startShared`. A member has no other way to a bot: `bot` and `system` are not among their features.
- **The bot asks too.** `shared-only.ts` reads every 10 seconds what is shared. Without an answer for a minute it opens nothing.
- **Real money is off.** See below.

## Where it is

| Part                                          | What it does                                                                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/db/src/strategy-offers.ts`          | The table `strategy_offers`: name, explanation, rule, results, for all or not. Who has it by name is in `strategy_shares`            |
| `packages/db/src/shared-start.ts`             | The document that says what a user started, and when                                                                                 |
| `packages/core/src/strategy/shared.ts`        | The numbers that a user reads, how sure they are, and the careful limits                                                             |
| `apps/web/server/sharing/owner.ts`            | The list for the super user, and the change                                                                                          |
| `apps/web/server/sharing/member.ts`           | What a user sees, starts and stops                                                                                                   |
| `apps/web/server/sharing/results.ts`          | The results and scores of a strategy. `refreshSharedResults` in `owner.ts` writes them into the offers, in the track job (`jobs.md`) |
| `/settings/sharing`, `/api/sharing`           | The page of the super user. Feature `system`                                                                                         |
| `/shared`, `/api/shared`, `…/start`, `…/stop` | The page of a user. Feature `shared_strategies`, which the super user does not have. `/` leads there                                 |
| `apps/bot/src/member-process.ts`              | The process of one user's bot                                                                                                        |

The capabilities are `strategy_sharing_read` and `strategy_share` for the super user, and `shared_strategies_list`, `shared_strategy_start` and
`shared_strategy_stop` for a user. They call the same functions, and each change is in the record of changes. They tell no
results, because some weeks are sealed for agents. For the same reason a share by an agent writes none down: the results that users read stay as they
were, or are missing until the track job has run.

## When sharing ends under a bot

1. The server answers 409 `in_use` and names everybody who trades the strategy. It ends nothing until `seen` holds their ids, so the super
   user has read who it is.
2. The bot hears of it within 10 seconds. It opens nothing new, and what it holds goes on by the strategy's own rule.
3. The page of the user says so in plain words.

## Run a user's bot

One process for each user, beside that of the owner's bots, which knows nothing of it:

```bash
MEMBER_ACCOUNT=<tenant> MEMBER_USER=<user> DATABASE_URL=… pnpm --filter bot member
```

It needs the document store and the key that reads prices, like the bot of the owner. It takes no more than a tenth of what
that key may ask, drops every setting for orders (`NOT_FOR_MEMBERS`), and trades the first paper bot of that tenant. While it does
not run, a start is refused with 409 `not_now`. A start gives $100 of play money, a quarter of the Kelly stake, and the limits that
`carefulStart` works out from the most that the user is willing to lose.

## What real money needs first

`startShared` refuses it with 409 `no_real_money` and looks for no key. All of this has to be there before that changes:

1. **The user's own key**, locked by `packages/vault`, which the web app can lock and only that user's process can open. Never the
   owner's: `findTradeKey` must not be asked for a member.
2. **A path for orders in the member's process**: a gateway with that key, a journal on a disk of its own, and the check of
   the account at Kalshi after a restart, as the owner's bot has them ([bot.md](bot.md)).
3. **A rule for two tenants in one market**, below.
4. **An alarm** when the process is gone while it holds something.

## Two tenants in the same market

Two bots with the same rule want the same contracts at the same moment. Each has its own account at Kalshi, so:

- **They compete.** The order that arrives first takes the best price, and the other pays more or gets nothing. Both bots count
  the whole book as theirs, because neither sees the other's order until it shows in the book.
- **They can trade with each other.** `self_trade_prevention_type` works inside one account. One that closes can sell to the one that
  opens, and both pay the fee.
- **They cannot mix up money.** Keys, limits, positions and journals belong to one tenant each.

On paper nothing of this happens: a paper bot takes no contract out of the book. The owner's process is not told of other
tenants, so nothing here slows or changes its orders. Before real money, a member's order should wait until the owner's for the same
signal is done, or take only what `allocate` (`packages/core/src/platform`) leaves of the capacity.
