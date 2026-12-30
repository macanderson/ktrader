# Strategies

How ktrader names a strategy, changes it and lets many bots trade it. The code is in
`packages/core/src/strategy`. It is pure: nothing in it reads a clock, a random source or
the network. Other parts of ktrader build on these types.

## The parts

| Part    | What it is                                                                  | File           |
| ------- | --------------------------------------------------------------------------- | -------------- |
| Body    | What the strategy does: a `Rule` without its size                           | `body.ts`      |
| Hash    | The name of exactly this body: SHA-256 of one canonical text                | `canonical.ts` |
| Version | One body with a number. It is never edited                                  | `version.ts`   |
| Channel | `stable` or `beta`. It points at one version and can point at another later | `follow.ts`    |
| Pin     | The version that one bot trades now, and what it follows                    | `follow.ts`    |
| Size    | How much one bot buys. It belongs to the bot and not to the strategy        | `sizing.ts`    |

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
  bound that gets tighter must not stop a bot that trades an older version.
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

Then update the bot before the web app writes the new version, and do not roll either back
afterwards. An older bot takes a new plan for a damaged one: it ends its run and holds its
positions to the result.

A test fails when a frozen hash moves, or when a version has no step or no example.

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

## Versions

`firstVersion` and `nextVersion` make drafts. `nextVersion` refuses a body with the hash of
the version before it, and a body for another contract type. To go back to an older
version, point the channel at it.

`publishedTs` and `withdrawnTs` are set once each. A withdrawn version is offered to nobody
new. A bot that trades it is not moved to another one.

`minEngineVersion` says which engine a version needs. `ENGINE_VERSION` goes up when a body
can ask for something that an older engine would leave out.

## Upgrades

Each bot stays on its version until its owner upgrades it. A new version in a channel is an
offer. `dueUpgrade` answers with the version to move to only when all of this is true:

- the bot follows a channel, and the channel points at a published version of the same
  strategy that was not withdrawn,
- the owner has agreed to exactly this version,
- the bot holds no position and has no order that may still trade.

A position is always closed by the version that opened it.

## The catalog

`packages/core/src/strategy/catalog.ts` is the list of strategies that ktrader offers. A
strategy has versions, counted from 1, and a version has a name, a sentence about it and a
rule. `learned-odds@2` names a version everywhere: in the commands, on the pages and in the
tests.

- **A new idea is a new version**, added at the end. Never change the rule of a version that
  exists: its results would then belong to something else.
- **What is in it** earned something in at least one of its tests, or could not be tested
  yet and says so. A version that only ever lost is taken out. The numbers of removed
  versions are not used again.
- **Any rule can be traded**, also one that is not in the catalog. Commit it on the Backtest
  page, and the Strategies page lists it under "Your own".
- **A bot that was assigned nothing** trades `learned-odds@5`: `defaultPlan` in
  `packages/core/src/bot.ts`. `docs/bot.md` says when a bot takes it.

`versionOf(rule)` finds the version that a rule belongs to, whatever its size.
`runsByStrategy` in `results.ts` sorts a bot's runs by it, and `advanceStrategies` in
`packages/live` follows every version on Kalshi's prices. `docs/architecture.md` says how.

## The results of a strategy

The Strategies, Bot and Backtest pages show one block for a strategy
(`apps/web/components/strategy-results`), so its results read the same everywhere:

- **The test.** What one contract made on average after fees, in dollars, where the true
  average most likely lies, and the days that it covers. The days that `advanceStrategies`
  followed come first. A rule that is not followed shows its newest backtest.
- **Each bot.** The same numbers for the paper bot and the real-money bot, from every run
  that traded this rule at any size.
- **Live against the test.** `compareWithTest` in `compare.ts` holds the two averages
  against each other. A bot is behind or ahead only when the difference is larger than both
  margins together, which add up as squares. With fewer than 30 trades or 5 days on either
  side the page says that there are too few.
- **Who trades it.** The bots whose run under way trades it, and the ones that will from
  their next start on.

`liveStats` gives a bot's trades the numbers of a test: one trade is one market, and a New
York day counts as one observation. `readStrategyResult` in
`apps/web/app/strategies/load.ts` finds the block for a bot or for the `bodyHash` of a rule.

`/backtest?rule=<name>` opens the Backtest page with a rule, by the same name that the
commands use: `version:learned-odds@2` or `saved:<id>`.

## Size and limits

`sizeOrder` works out what the bot's size asks for, in the same way as the engine. When
that is more than its limits allow, it gives the largest number of whole contracts that
fits. A strategy that suggests 5 contracts buys 2 for a bot with a limit of 2. The answer
is zero, with a reason, only when not one contract fits.

It asks `checkOrder`, so there is one place that knows the limits. `checkOrder` is still
the last gate, and looks at every order before it leaves.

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

ktrader publishes strategies, and an account can have private ones. The model supports
sharing from the start, behind a launch gate that is closed.

What customers can build, and in which format, is left open on purpose. Nothing here
decides it.
