# @ktrader/contracts

A contract type is one kind of Kalshi contract that ktrader follows, makes odds
for and sells. This package holds what is needed to load contract types, and one
sample. ktrader's own models and strategies are in a private package.

| Path              | What it is                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `src/package.ts`  | The shape of a package of contract types, and a check for it                               |
| `src/load.ts`     | Loads packages by the names in `CONTRACT_PACKAGES`                                         |
| `src/registry.ts` | All loaded contract types and ktrader's strategies for them                                |
| `src/sample`      | One contract type with one strategy. Its odds are a textbook formula: do not trade on them |

## Who loads packages

The engine, once, when it starts. The bot does not yet. The web app and the stream never
do. Lint enforces that.

`CONTRACT_PACKAGES` holds the names of the packages, with commas between them:

- `@ktrader/contracts/sample` on a laptop, in tests and in CI.
- `@macanderson/ktrader-contracts` in production. The images that are built from
  this repository do not have it. The private repository adds it to them.

A process ends with code 78 and names every package that is missing or that it
cannot use. It does not go on without one.

This repository installs, builds and passes its tests without the private
package. Never add that package to a `package.json` here.

## Write a package

Export `contracts`, in the shape of `ContractPackage`. Start from `src/sample`.

- The id of a contract type and the id of a strategy never change. Both are
  stored with every signal.
- A series belongs to one contract type, so the sample cannot be loaded together
  with another package that covers `KXBTC15M`.
- A strategy is data, never code. A published version never changes: a change is
  a new version.
- Change `modelVersion` whenever the model would give other odds for the same
  inputs.
- `createModel` throws when it cannot run one of the strategies, for example a
  rule for another market. The registry tries each strategy once at the start.
- A model gets the time as an argument. It uses nothing dated later.
