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
import {
  EVERY_MINUTE,
  LEARNED_ODDS,
  PATIENT_FAVORITE,
} from "../rules/learned-odds"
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

/** Every minute, but only the side that already costs 70¢ or more. */
const FAVORITES: Rule = {
  ...EVERY_MINUTE,
  filters: {
    ...EVERY_MINUTE.filters,
    price: { ...EVERY_MINUTE.filters.price, min: 70 },
  },
}

/** The same rule with another least edge, in cents. */
const withEdge = (rule: Rule, minEdge: number): Rule => ({
  ...rule,
  entry: { kind: "edge", minEdge, odds: "blended" },
})

/**
 * The same rule with an order that pays up to the edge: when the price has moved
 * by the time the order arrives, it still fills, as long as the edge is left.
 */
const upToEdge = (rule: Rule): Rule => ({
  ...rule,
  order: { kind: "take", maxSlippage: 0, upTo: "edge" },
})

/**
 * The same rule with an order that may pay up to 10¢ more than the price it saw.
 * It pays what is offered, so it only pays more when the price has moved on the way.
 */
const upToTenCents = (rule: Rule): Rule => ({
  ...rule,
  order: { kind: "take", maxSlippage: 10 },
})

/**
 * The same rule with a bid that goes first: the order waits at the best bid for
 * 5 seconds, and what it has not bought by then is bought at once, for up to 10¢
 * more than the price it saw when it decided.
 */
const bidFirst = (rule: Rule): Rule => ({
  ...rule,
  order: { kind: "take", maxSlippage: 10, bidFirst: 5 },
})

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
        rule: EVERY_MINUTE,
      },
      {
        name: "Edges above 3¢",
        note: "Every minute, but only what looks at least 3¢ too cheap after the fee. It trades much less often.",
        rule: withEdge(EVERY_MINUTE, 3),
      },
      {
        name: "Favorites from 70¢",
        note: "Every minute, but only the side that already costs 70¢ or more. It wins often and little, so one loss takes back several wins.",
        rule: FAVORITES,
      },
      {
        name: "Every minute, up to the edge",
        note: "Every minute, and the order still fills when the price has moved on the way, as long as 1¢ is left after the fee.",
        rule: upToEdge(EVERY_MINUTE),
      },
      {
        name: "Favorites, up to the edge",
        note: "The side that costs 70¢ or more, and the order still fills when the price has moved on the way, as long as 1¢ is left after the fee.",
        rule: upToEdge(FAVORITES),
      },
      {
        name: "Edges above 2¢, up to the edge",
        note: "Every minute, but only what looks at least 2¢ too cheap after the fee, also at the price that the order ends up paying.",
        rule: upToEdge(withEdge(EVERY_MINUTE, 2)),
      },
      {
        name: "Favorites with edges above 2¢, up to the edge",
        note: "The side that costs 70¢ or more, but only what looks at least 2¢ too cheap after the fee, also at the price that the order ends up paying.",
        rule: upToEdge(withEdge(FAVORITES, 2)),
      },
      {
        name: "Favorites, pays up to 10¢ more",
        note: "The side that costs 70¢ or more. The order may pay up to 10¢ more than the price it saw, so it still fills when the price has moved on the way. It pays what is offered.",
        rule: upToTenCents(FAVORITES),
      },
      {
        name: "Favorites, bid first",
        note: "The side that costs 70¢ or more. The order waits at the best bid for 5 seconds first, without a fee. What is left is then bought at once, for up to 10¢ more than the price it saw.",
        rule: bidFirst(FAVORITES),
      },
      {
        name: "Favorites with edges above 0.5¢",
        note: "Every minute, the side that costs 70¢ or more, when it looks at least 0.5¢ too cheap after the fee. A lower bar than 1¢, so it buys more often.",
        rule: withEdge(FAVORITES, 0.5),
      },
      {
        name: "Favorites with edges above 0.5¢, pays up to 10¢ more",
        note: "The side that costs 70¢ or more, when it looks at least 0.5¢ too cheap after the fee. The order may pay up to 10¢ more than the price it saw, and it pays what is offered.",
        rule: upToTenCents(withEdge(FAVORITES, 0.5)),
      },
      {
        name: "Favorites with edges above 0.5¢, bid first",
        note: "The side that costs 70¢ or more, when it looks at least 0.5¢ too cheap after the fee. Waits at the best bid for 5 seconds first. What is left is then bought for up to 10¢ more than the price it saw.",
        rule: bidFirst(withEdge(FAVORITES, 0.5)),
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
        rule: PATIENT_FAVORITE,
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
