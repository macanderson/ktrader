/**
 * What a package of contract types looks like from the outside.
 *
 * A package is a module with one named export, `contracts`. The sample next to this
 * file is one. ktrader's own contract types are another: they live in a private
 * repository, and this one never needs them to install, build or pass its tests.
 */
import type { ContractType } from "@ktrader/core/platform/contract-type"
import { SOURCES } from "@ktrader/core/platform/rights"
import { strategyProblem } from "@ktrader/core/platform/strategy"
import type { StrategyPackage } from "@ktrader/core/platform/strategy"

export interface ContractPackage {
  /** The version of this shape. */
  format: 1
  contractTypes: readonly ContractType[]
  /** ktrader's strategies for them. All versions that somebody may still trade. */
  strategies: readonly StrategyPackage[]
}

type Fields = Readonly<Record<string, unknown>>

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
const SERIES = /^[A-Z0-9]+$/
/** What the engine and the bot call. */
const METHODS = ["readTicker", "events", "follow", "createModel"] as const

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== ""

const isListOf = (value: unknown, isGood: (one: unknown) => boolean): boolean =>
  Array.isArray(value) && value.length > 0 && value.every(isGood)

/**
 * Everything that is wrong with what a package exports, one sentence each. Empty when
 * it can be used. The compiler has not seen the package together with this code, so
 * nothing about it is taken for granted.
 */
export function packageProblems(value: unknown): string[] {
  if (!isFields(value)) return ['It has no export named "contracts".']
  if (value.format !== 1)
    return ["It has a format that this version of ktrader does not know."]
  const { contractTypes, strategies } = value
  if (!Array.isArray(contractTypes) || contractTypes.length === 0)
    return ["It holds no contract type."]
  if (!Array.isArray(strategies)) return ["It holds no list of strategies."]
  return [
    ...contractTypes.flatMap(contractTypeProblems),
    ...strategies.flatMap((strategy: unknown, index) => {
      const problem = strategyProblem(strategy)
      return problem === null ? [] : [`Strategy ${index + 1}: ${problem}`]
    }),
  ]
}

function contractTypeProblems(value: unknown, index: number): string[] {
  const label = `Contract type ${index + 1}`
  if (!isFields(value)) return [`${label} is not an object.`]
  const problems: string[] = []
  const need = (isGood: boolean, what: string): void => {
    if (!isGood) problems.push(`${label} ${what}.`)
  }
  need(
    isText(value.id) && SLUG.test(value.id),
    "needs an id of lowercase words with hyphens"
  )
  need(isText(value.name), "needs a name")
  need(value.venue === "kalshi", "is not for Kalshi")
  need(
    isListOf(value.series, (one) => isText(one) && SERIES.test(one)),
    "names no Kalshi series"
  )
  need(
    isListOf(value.sources, (one) => SOURCES.some((source) => source === one)),
    "names no source, or one that ktrader does not know"
  )
  need(isText(value.modelVersion), "needs the version of its model")
  for (const method of METHODS)
    need(typeof value[method] === "function", `has no ${method}()`)
  return problems
}
