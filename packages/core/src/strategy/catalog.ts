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
import { FAVORITES, FAVORITES_PAY_MORE } from "../rules/favorites"
import {
  EVERY_MINUTE,
  LEARNED_ODDS,
  PATIENT_FAVORITE,
} from "../rules/learned-odds"
import { toBody } from "./body"
import { contentHash } from "./canonical"
import { engineGap } from "./version"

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

/** The same rule with another least edge, in cents. */
const withEdge = (rule: Rule, minEdge: number): Rule => ({
  ...rule,
  entry: { kind: "edge", minEdge, odds: "blended" },
})

/** The same rule with the order of `FAVORITES_PAY_MORE`: it may pay up to 10¢ more than the price it saw. */
const payingMore = (rule: Rule): Rule => ({
  ...rule,
  order: FAVORITES_PAY_MORE.order,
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

/** The same rule on odds from the numbers that are learned again each night (pricing/nightly.ts). */
function nightly(rule: Rule): Rule {
  const { entry } = rule
  if (entry.kind !== "edge") throw new Error("This rule reads no odds of ours.")
  return { ...rule, entry: { ...entry, numbers: "nightly" } }
}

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
        name: "Favorites, pays up to 10¢ more",
        note: "The side that costs 70¢ or more. Pays up to 10¢ more than the price it saw when the price has moved on the way. It pays what is offered.",
        rule: FAVORITES_PAY_MORE,
      },
      {
        name: "Favorites, bid first",
        note: "The side that costs 70¢ or more. Waits at the best bid for 5 seconds first, then buys what is left for up to 10¢ more than the price it saw.",
        rule: bidFirst(FAVORITES),
      },
      {
        name: "Favorites with edges above 0.5¢",
        note: "Every minute, the side that costs 70¢ or more, when it looks at least 0.5¢ too cheap after the fee. A lower bar than 1¢, so it buys more often.",
        rule: withEdge(FAVORITES, 0.5),
      },
      {
        name: "Favorites with edges above 0.5¢, pays up to 10¢ more",
        note: "The side that costs 70¢ or more, when it looks at least 0.5¢ too cheap after the fee. Pays up to 10¢ more than the price it saw when the price has moved on the way. It pays what is offered.",
        rule: payingMore(withEdge(FAVORITES, 0.5)),
      },
      {
        name: "Favorites with edges above 0.5¢, bid first",
        note: "The side that costs 70¢ or more, when it looks at least 0.5¢ too cheap after the fee. Waits at the best bid for 5 seconds first, then buys what is left for up to 10¢ more than the price it saw.",
        rule: bidFirst(withEdge(FAVORITES, 0.5)),
      },
      {
        name: "Favorites with nightly numbers, pays up to 10¢ more",
        note: "The side that costs 70¢ or more, by odds whose numbers are learned again each night. Pays up to 10¢ more than the price it saw when the price has moved on the way. It pays what is offered.",
        rule: nightly(FAVORITES_PAY_MORE),
      },
      {
        name: "Favorites with nightly numbers, bid first",
        note: "The side that costs 70¢ or more, by odds whose numbers are learned again each night. Waits at the best bid for 5 seconds first, then buys what is left for up to 10¢ more than it saw.",
        rule: nightly(bidFirst(FAVORITES)),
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

/**
 * What the Bot page offers a paper bot as "Our best setup": ids of versions, best
 * first, by what the tests made after fees. A better version goes to the front.
 */
export const BEST_VERSIONS: readonly string[] = [
  "learned-odds@10",
  "learned-odds@5",
]

export interface BestChoice {
  /** The best version that the bot's engine can trade. */
  version: CatalogVersion
  /** The best of all, when only a newer bot can trade it. Null when it is `version`. */
  better: CatalogVersion | null
}

/** The best version for a bot, by the engine in its status. Null when it can trade none of them. */
export function bestFor(
  status: { engine?: number } | null,
  ids: readonly string[] = BEST_VERSIONS
): BestChoice | null {
  const versions = ids.flatMap((id) => findVersion(id) ?? [])
  const [best] = versions
  const version = versions.find(({ rule }) => engineGap(status, rule) === null)
  if (best === undefined || version === undefined) return null
  return { version, better: version === best ? null : best }
}

/** Null for an id that is not in the list. */
export const findStrategy = (id: string): CatalogStrategy | null =>
  STRATEGIES.find((one) => one.id === id) ?? null

/** What a version is called where its strategy does not stand next to it, for example "Learned odds 2: every minute". */
export function versionName({ strategyId, n, name }: CatalogVersion): string {
  const whole = findStrategy(strategyId)
  return `${whole?.name ?? strategyId} ${n}: ${name.charAt(0).toLowerCase()}${name.slice(1)}`
}
