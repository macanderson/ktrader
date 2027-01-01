/**
 * What the Strategies tab of the Lab shows: the strategies of the code catalog, with every
 * version, and no result. What a version made is on its own page, `/strategies/<version>`.
 */
import type { Rule } from "@ktrader/core"
import { ruleInWords } from "@ktrader/core/rules/describe"
import {
  type CatalogStrategy,
  findStrategy,
  STRATEGIES,
} from "@ktrader/core/strategy/catalog"

export interface LabVersion {
  /** "learned-odds@2" */
  id: string
  n: number
  name: string
  note: string
  /** The rule in one or two sentences. */
  rule: string
}

export interface LabStrategy {
  /** "learned-odds" */
  id: string
  name: string
  /** What it bets on. */
  note: string
  /** The kinds of contract that its versions trade, each once. */
  markets: string[]
  /** Newest first. */
  versions: LabVersion[]
}

const marketOf = (rule: Rule): string =>
  ruleInWords(rule).parts.find(({ label }) => label === "Market")?.text ??
  rule.market

const shown = ({ id, name, note, versions }: CatalogStrategy): LabStrategy => ({
  id,
  name,
  note,
  markets: [...new Set(versions.map(({ rule }) => marketOf(rule)))],
  versions: versions
    .map((version) => ({
      id: version.id,
      n: version.n,
      name: version.name,
      note: version.note,
      rule: ruleInWords(version.rule).sentence,
    }))
    .reverse(),
})

/** In the order of the catalog. */
export const readLabStrategies = (): LabStrategy[] => STRATEGIES.map(shown)

/** Null when the catalog has no strategy with this id. */
export function readLabStrategy(id: string): LabStrategy | null {
  const found = findStrategy(id)
  return found && shown(found)
}
