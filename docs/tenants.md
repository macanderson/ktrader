# Tenants

Every person who uses ktrader has a tenant of their own, and nobody reaches what belongs to another. Read this before
you add a table, a document, a route, a page, a capability, a job or a file that holds or shows data.

A **tenant** is a row of `accounts`. The owner's has the id `owner` and came first. Its one user is the **super user**: role
`owner`, id `owner`, and the table `users` takes no second one. Everybody else is a **member** with a tenant that
`createTenant` of `@ktrader/db/tenant-users` makes, with email, first and last name in `user_profiles`. The super user adds them in
Settings, "Users" or through the agent, and they sign in by mail: `docs/architecture.md`, "Signing in by mail".

## The one way to data

```ts
const session = … // a cookie that this deployment signed: app/owner.ts
const viewer = … // { userId, role, accountId } of whoever that is now. `route` and `requireViewerPage` hand it over
const { store, openDb } = storageOf(viewer) // apps/web/server/storage.ts
```

- `tenantOf(viewer)` (`packages/db/src/tenant.ts`) says whose data it is. It throws `NoTenantError` when that is not certain,
  so a query without a tenant fails and never falls back to the owner's.
- **Rows.** `openDb()` of a member runs each statement as the role `ktrader_app` with the tenant set for that transaction.
  Row-level security then lets no other row through, also for a query that forgot its `where`. A table without a grant
  for that role refuses. The super user gets the plain handle, for which the same policies leave the owner's rows alone.
- **Documents.** `store` takes names that begin with `<area>/<tenant>/` for the areas of `TENANT_AREAS`, and reads
  `SHARED_AREAS`. Any other name throws `NotYoursError`, for a member. So an area that nobody listed is the super user's alone.
- **Keys.** `environmentVault().find(viewer, …)` gives the keys of the environment to the owner only. There is no fallback. The model
  keys of the server's environment follow the same rule (`server/agent/credentials.ts`). `readKeyOf(viewer)` (`server/read-key.ts`) gives
  the key for the statement of an account at Kalshi. `readKey` of `app/api/cron/cron.ts` is the owner's, for jobs alone.
- **Features.** `can(viewer, feature)` says what somebody may use. `system` is the super user's alone: research, experiments,
  strategies that nobody was given, coding sessions, GitHub issues, jobs, Shepherd and health. A capability that `needs: "system"` is neither
  listed for a member's agent nor carried out for it.

## What is whose

| Data                                                                                                                                                                                                   | Whose                          | What holds the boundary                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ | --------------------------------------------------------------------------------------- |
| Rows with `account_id`: runs, orders, fills, equity, deleted runs, saved rules, settings, alerts, trials, connections, consents, bots, statements, subscriptions, grants, profiles and shares          | The tenant's                   | Row-level security                                                                      |
| `experiments`, `experiment_*`, `strategies`, `strategy_versions`, `bench_moves`                                                                                                                        | The super user's, by feature   | Row-level security, and `system` in front                                               |
| Documents `bot/<tenant>/`: list of bots, commands, state, status, signals, turns, what each turn was decided by, activity, own prices, record of trades, deposits and withdrawals, release, event ages | The tenant's                   | `tenantDocuments`                                                                       |
| Documents `agent/<tenant>/`: model keys, chats, refusals, the record of changes, Shepherd's days                                                                                                       | The tenant's                   | `tenantDocuments`; Shepherd also by `system`                                            |
| Documents `artifacts/<tenant>/`: the reports of the library, every version of each                                                                                                                     | The tenant's                   | `tenantDocuments`                                                                       |
| Documents `statements/<tenant>/`: the kept history of the account at Kalshi, and the lines of cash that somebody entered                                                                               | The tenant's                   | `tenantFolder`, in `packages/db/src/statement-kept.ts`                                  |
| Documents `backtest/<tenant>/` and `strategies/<tenant>/`: backtests, their answers, results of strategies, deleted ones                                                                               | The tenant's                   | `tenantDocuments`                                                                       |
| Documents `datasets/`, `news/`, `underlyings/`, `index/`, `trust/`, and the single ones of `SHARED_DOCUMENTS`                                                                                          | Shared, read only              | `SHARED_AREAS`, `SHARED_DOCUMENTS`                                                      |
| Live prices (`/api/stream`), the odds and what they learn from the market (`jobs/nights.json`)                                                                                                         | Shared, read only              | The features `live` and `journal`                                                       |
| What markets paid: `outcomes`, `market_payouts`                                                                                                                                                        | Shared, read only              | `ktrader_app` may read them and nothing else                                            |
| ktrader's own signals: `predictions`, `tier_results`, `whale_orders`, `news_items`, `packed_days`, documents `journal/` and `journal-packed/`                                                          | Shared, read only              | The feature `journal`, through `signalsFor(viewer)`. `ktrader_app` has no grant on them |
| Every other document: `jobs/`, `watch/`, `limits/`, research, the tape                                                                                                                                 | The super user's and the jobs' | `tenantDocuments` refuses them                                                          |
| `user_access`: when somebody was invited, signed in, and from when on their sessions count                                                                                                             | A tenant reads its own line    | Row-level security. Only an operator writes it                                          |
| `sign_in_links`: hashes of links and codes                                                                                                                                                             | A tenant reads its own lines   | Row-level security. Only an operator, which is the sign-in, writes one                  |
| `accounts`, `members`, `users`                                                                                                                                                                         | A tenant reads its own line    | Row-level security                                                                      |
| Products, prices, gates, source rights, signals for sale                                                                                                                                               | The platform's (`platform.md`) | Row-level security and grants                                                           |
| The browser's own storage: theme, layout, choices, chats                                                                                                                                               | The signed-in user's           | `lib/settings/who.ts` tells the browser whose they are                                  |

**Caches** (`"use cache"`) hold only what is the same for everybody, and open it with `systemStorage()`. What a process keeps of a
tenant, such as the ledger of `app/reports/load.ts`, has `tenantOf(viewer)` in its key. **Limits** on how often
somebody asks count by tenant. **Logs** name the tenant in `account` and hold no content. **Jobs** work for the system and the
owner's tenant, and a member's session starts none. An answer of the agent whose server is gone goes on by itself in the owner's
tenant alone. A member's goes on as soon as they look at the conversation.

## A share of a strategy

`strategy_shares` holds which version the super user gave to which user (`packages/db/src/strategy-shares.ts`). Nobody has one until
it is given, a tenant can read only its own, and only an operator writes one. `strategy_offers` holds what users read of it, and the
rule, which no tenant can read. [shared-strategies.md](shared-strategies.md) has the rest.

## Bots and money

One process on AWS runs the bots of the owner's tenant, with the keys of its environment. It looks at no other tenant's folder. A
member's bot for a shared strategy has a process of its own, on paper ([shared-strategies.md](shared-strategies.md)). Everywhere else the
web app refuses a member's command with `no_server` (`serverProblem` in `app/api/bot/service.ts`), and would not write one that
nobody carries out. A stop always passes. Rules such as one bot with real money for each contract type read the list of one
tenant, and count within it.

## A person's own Kalshi key

Everybody who signs in can save a Kalshi key of their own: Settings, Kalshi (`components/settings/kalshi-key.tsx`). The owner's note of
2 January 2027 says who it is for: "this is for when we scale to open this up to other users. not professional and not for a profit but
for people like my mom". So family and friends who have never seen an API key, no traders by trade and no paying customers.

**Nothing uses a saved key yet.** The owner's bots, prices and reports go on with the keys of the environment, whatever is saved here. The page
says so too. A bot with real money changes its key only by a step that a person takes, never because one was saved.

- **Whose it is.** One row of `trading_connections`, so row-level security holds. Only the signed-in person adds, checks, replaces or
  removes it, at `POST /api/kalshi/key` and from ktrader's own page. The tenant comes from the session.
- **What is checked.** `packages/kalshi/src/key-file.ts` reads the files, and `key-check.ts` asks Kalshi for the list of the account's keys,
  which also says what this one may do. No order is placed. A key that Kalshi refuses, or could not be asked about, is not saved.
- **The lock.** `packages/vault`. The web app holds the public half, `VAULT_PUBLIC_KEY`, and can only lock. The private half is for the bot's
  server alone. The tenant, the connection and the exchange are bound into each locked key, so one that is copied into another row does
  not open. `docs/operations.md`, "The lock for saved Kalshi keys", says how to make the two halves.
- **Who can see it.** Nobody, once it is saved: not its owner, not the super user, no agent. `ktrader_app` may write `encrypted_key` and not read
  it, and reading it as an operator is on record. Everybody else sees the type, a few characters of the ID, what it may do and two times.
- **Agents** have `kalshi_key_read` and nothing that adds, replaces or removes a key, and K Agent is told never to ask for one.
- **Removing one** is refused while a bot that is not put away trades with it, and so is replacing it: its orders would be left alone.

Before a member's bot may trade with a saved key, a process has to run the bots of that tenant, open the key with
`readEncryptedKey` and `openKey` for its own tenant only, call `noteConnectionCheck` when Kalshi refuses it, and have no other key to fall back to.

## When you add something

- **A table** with anything of a person gets `account_id` first in its key, the policies of `ownedBy`, and grants for what a tenant does itself.
  `tenancy.test.ts` and `client.test.ts` fail without them.
- **A document** gets its name from `tenantFolder(area, viewer)`. Shared market data gets a line in `SHARED_AREAS`.
- **A route, a reading or a capability** gets its line in `apps/web/app/api/tenants.test.ts`, which fails until it has one. Two
  members with every feature ask it there for their own things and for those of everybody else.
- **A reader of ktrader's own signals** takes `signalsFor(viewer)` of `server/storage.ts`, which is null without the feature `journal`.
- **A capability or a page of the super user** needs `system`.
- **Work of the system** that opens a store itself gets a line with its reason in `scripts/check-tenants.mjs`. CI runs that check
  through `.github/checks/tenants.test.mjs`.
- The tenant comes from the viewer. Never take it from an address, a body, a tool's input or an id.
