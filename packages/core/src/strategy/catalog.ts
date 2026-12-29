/**
 * Every strategy that ktrader trades, with all of its versions.
 *
 * A strategy stays here while its tests made money, or while it has not been tested.
 * One that only lost is deleted. A version is never edited: another rule is another
 * version, at the end of the list. So a result always belongs to exactly one rule.
 *
 * No result is written down here. The app works them out and keeps them private.
 */
import type { Rule, RuleMarket } from "../rule"
import { EVERY_MINUTE, LEARNED_ODDS } from "../rules/every-minute"
import { PRESETS } from "../rules/presets"
import { toBody } from "./body"
import { contentHash } from "./canonical"

export interface CatalogVersion {
  /** `<strategy>@<n>`, for example `learned-odds@2`. Names this version everywhere. */
  id: string
  strategyId: string
  /** Counts from 1. */
  n: number
  /** What sets this version apart, in a few words. */
  name: string
  note: string
  rule: Rule
  /** `bodyHash` of the rule. */
  hash: string
}

export interface CatalogStrategy {
  id: string
  name: string
  /** What it bets on, and what speaks against it. */
  note: string
  /** Oldest first. */
  versions: readonly CatalogVersion[]
}

/** The contract type that a rule trades, as strategies and test data name it. */
export const CONTRACT_TYPES: Record<RuleMarket, string> = {
  updown: "btc-15m",
  above: "btc-hourly",
  range: "btc-hourly-range",
}

/**
 * The name of what a rule does, whatever its size. Two rules with the same name are
 * the same strategy version, so runs and tests of any size count for it.
 */
export const bodyHash = (rule: Rule): string =>
  contentHash(toBody(rule, CONTRACT_TYPES[rule.market]))

const strategy = (
  { id, name, note }: Pick<CatalogStrategy, "id" | "name" | "note">,
  versions: Pick<CatalogVersion, "name" | "note" | "rule">[]
): CatalogStrategy => ({
  id,
  name,
  note,
  versions: versions.map((version, index) => ({
    ...version,
    id: `${id}@${index + 1}`,
    strategyId: id,
    n: index + 1,
    hash: bodyHash(version.rule),
  })),
})

const everyMinute = EVERY_MINUTE.rule

export const STRATEGIES: readonly CatalogStrategy[] = [
  strategy(
    {
      id: "learned-odds",
      name: "Learned odds",
      note: "Trusts our odds only as far as they were right in the weeks before, two weeks at least, and buys what then looks cheap. Holds every contract to its result.",
    },
    [
      {
        name: "Once a window",
        note: "Buys the first time a side looks cheap, and then nothing more in that window.",
        rule: LEARNED_ODDS,
      },
      {
        name: "Every minute",
        note: "Buys again in every minute that still looks cheap. The contracts of one window mostly win or lose together.",
        rule: everyMinute,
      },
      {
        name: "Edges above 3¢",
        note: "Every minute, but only what looks at least 3¢ too cheap after the fee. It trades much less often.",
        rule: {
          ...everyMinute,
          entry: { kind: "edge", minEdge: 3, odds: "blended" },
        },
      },
      {
        name: "Favorites from 70¢",
        note: "Every minute, but only the side that already costs 70¢ or more. It wins often and little, so one loss takes back several wins.",
        rule: {
          ...everyMinute,
          filters: {
            ...everyMinute.filters,
            price: { ...everyMinute.filters.price, min: 70 },
          },
        },
      },
    ]
  ),
  strategy(
    {
      id: "patient-favorite",
      name: "Hourly patient favorite",
      note: "Bids for the likely side of a price level and pays no fee. It tends to fill just when the price turns, which may cost more than it saves.",
    },
    [
      {
        name: "First version",
        note: "Waits at the best bid for 60 seconds at a time.",
        rule: ruleOf("patient-favorite"),
      },
    ]
  ),
]

/** All versions of all strategies, in the order of the list. */
export const STRATEGY_VERSIONS: readonly CatalogVersion[] = STRATEGIES.flatMap(
  ({ versions }) => versions
)

/** Null for an id that is not in the list. */
export const findVersion = (id: string): CatalogVersion | null =>
  STRATEGY_VERSIONS.find((version) => version.id === id) ?? null

/** The version that this rule is, whatever its size. Null for a rule of the owner's own. */
export function versionOf(rule: Rule): CatalogVersion | null {
  const hash = bodyHash(rule)
  return STRATEGY_VERSIONS.find((version) => version.hash === hash) ?? null
}

/** Null for an id that is not in the list. */
export const findStrategy = (id: string): CatalogStrategy | null =>
  STRATEGIES.find((one) => one.id === id) ?? null

/** What a version is called where its strategy does not stand next to it, for example "Learned odds 2: every minute". */
export function versionName({ strategyId, n, name }: CatalogVersion): string {
  const whole = findStrategy(strategyId)
  return `${whole?.name ?? strategyId} ${n}: ${name.charAt(0).toLowerCase()}${name.slice(1)}`
}

function ruleOf(id: string): Rule {
  const preset = PRESETS.find((one) => one.id === id)
  if (!preset) throw new Error(`The rule ${id} is gone from the presets.`)
  return preset.rule
}
