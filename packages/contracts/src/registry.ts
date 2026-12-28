/** Every contract type of this process, and ktrader's strategies for each of them. */
import type { ContractType } from "@ktrader/core/platform/contract-type"
import type { StrategyPackage } from "@ktrader/core/platform/strategy"

import type { ContractPackage } from "./package"

export interface Registry {
  readonly contractTypes: readonly ContractType[]
  /** Null for an id that no package has. */
  contractType(id: string): ContractType | null
  /** The contract type that a market belongs to. Null when it is none of ours. */
  contractTypeOf(ticker: string): ContractType | null
  /** ktrader's strategies for one contract type, in every version that was loaded. */
  strategiesOf(contractTypeId: string): readonly StrategyPackage[]
}

/** The packages cannot be used. The message lists every problem. */
export class ContractPackageError extends Error {
  override readonly name = "ContractPackageError"

  constructor(readonly problems: readonly string[]) {
    super(problems.join("\n"))
  }
}

/** Joins the packages. Throws a `ContractPackageError` when two of them claim the same thing. */
export function createRegistry(packages: readonly ContractPackage[]): Registry {
  const contractTypes = packages.flatMap((one) => one.contractTypes)
  const strategies = packages.flatMap((one) => one.strategies)
  const problems = [
    ...clashes(contractTypes),
    ...strategyClashes(strategies, contractTypes),
  ]
  if (problems.length > 0) throw new ContractPackageError(problems)

  const byId = new Map(contractTypes.map((type) => [type.id, type]))
  return {
    contractTypes,
    contractType: (id) => byId.get(id) ?? null,
    contractTypeOf: (ticker) =>
      contractTypes.find((type) => type.readTicker(ticker) !== null) ?? null,
    strategiesOf: (contractTypeId) =>
      strategies.filter((one) => one.contractTypeId === contractTypeId),
  }
}

/** Every signal and grant is stored under an id, and a market has one set of odds. So neither may be there twice. */
function clashes(contractTypes: readonly ContractType[]): string[] {
  return [
    ...repeated(contractTypes.map(({ id }) => id)).map(
      (id) => `Two contract types have the id ${id}.`
    ),
    ...repeated(contractTypes.flatMap(({ series }) => [...series])).map(
      (series) => `Two contract types cover the series ${series}.`
    ),
  ]
}

function strategyClashes(
  strategies: readonly StrategyPackage[],
  contractTypes: readonly ContractType[]
): string[] {
  const problems = repeated(
    strategies.map(({ id, version }) => `${id} version ${version}`)
  ).map((name) => `The strategy ${name} is there twice.`)
  const homes = new Map<string, string>()
  for (const { id, version, contractTypeId, publisher } of strategies) {
    const name = `The strategy ${id} version ${version}`
    // The strategies that customers publish are rows in the database, never part of a package.
    if (publisher.kind !== "ktrader")
      problems.push(`${name} was not published by ktrader.`)
    if (!contractTypes.some((type) => type.id === contractTypeId))
      problems.push(
        `${name} is for the contract type ${contractTypeId}, which no package has.`
      )
    const home = homes.get(id) ?? contractTypeId
    homes.set(id, home)
    if (home !== contractTypeId)
      problems.push(`${name} is for another contract type than its versions.`)
  }
  return problems
}

/** What is in the list more than once, each named once. */
function repeated(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const twice = new Set<string>()
  for (const name of names) (seen.has(name) ? twice : seen).add(name)
  return [...twice]
}
