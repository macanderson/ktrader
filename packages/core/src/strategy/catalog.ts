/**
 * Every strategy that ktrader trades, with all of its versions.
 *
 * All of them are listed and can be picked, whatever they made: the owner chooses, and
 * deletes what they do not want (`apps/web/app/strategies/deleted.ts`). A version that the owner
 * deleted stays here, because runs, orders and tests name it. A version is never edited:
 * another rule is another version, at the end of its strategy's list. So a result always
 * belongs to exactly one rule.
 *
 * No result is written down here. The app works them out and keeps them private.
 */
import type { PlanMarket } from "../plan-legs"
import type { Rule, RuleMarket } from "../rule"
import {
  ABOVE_98,
  ABOVE_98_BID_FIRST,
  ABOVE_98_STOP_65,
} from "../rules/above-98"
import { FAVORITES, FAVORITES_PAY_MORE } from "../rules/favorites"
import { onceForEach } from "../rules/hash"
import { IDEAS } from "../rules/ideas"
import { LADDER_ABOVE_98 } from "../rules/ladder-above-98"
import {
  EVERY_MINUTE,
  LEARNED_ODDS,
  PATIENT_FAVORITE,
} from "../rules/learned-odds"
import {
  ENTRIES_BY_CHANGE,
  ENTRIES_BY_TURN,
  EXITS_BY_CHANGE,
  EXITS_BY_TURN,
} from "../rules/pace-test"
import { toBody } from "./body"
import { contentHash } from "./canonical"
import { engineGap } from "./version"

/** The strategy whose versions are only there to be compared in pairs: `rules/pace-test.ts`. */
export const PACE_TEST = "pace-test"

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
  /** What it bets on. */
  note: string
  /** The share of the stake that the editor of a set starts this strategy with. Left out, 1. */
  startShare?: number
  /** Oldest first. */
  versions: readonly CatalogVersion[]
}

/** The contract type that a rule trades, as strategies and test data name it. */
export const CONTRACT_TYPES: Record<RuleMarket, string> = {
  updown: "btc-15m",
  above: "btc-hourly",
  range: "btc-hourly-range",
  // The same contracts. The body says by its market that the rule takes those of an hour as one.
  ladder: "btc-hourly",
}

/**
 * The name of what a rule does, whatever its size. Two rules with the same name are
 * the same strategy version, so runs and tests of any size count for it.
 */
export const bodyHash = onceForEach((rule: Rule): string =>
  contentHash(toBody(rule, CONTRACT_TYPES[rule.market]))
)

/**
 * The name of a set of strategies in one account: each strategy (`bodyHash`), what it
 * trades, and its share, in the order of the set, because the first one orders first.
 * Any change gives another name, so no test of a set is taken for that of another one.
 * It never looks like a `bodyHash`.
 */
export const setKey = (
  parts: readonly (Readonly<PlanMarket> & { hash: string })[]
): string =>
  parts
    .map(({ hash, series, share, grows }) =>
      [hash, series, share, ...(grows ? ["grows"] : [])].join(" ")
    )
    .join(" + ")

const strategy = (
  about: Omit<CatalogStrategy, "versions">,
  versions: Pick<CatalogVersion, "name" | "note" | "rule">[]
): CatalogStrategy => ({
  ...about,
  versions: versions.map((version, index) => ({
    ...version,
    id: `${about.id}@${index + 1}`,
    strategyId: about.id,
    n: index + 1,
    hash: bodyHash(version.rule),
  })),
})

/** The same rule with another least edge, in cents, and the edge from which on it leaves a side to another rule. */
const withEdge = (rule: Rule, minEdge: number, maxEdge?: number): Rule => ({
  ...rule,
  entry: {
    kind: "edge",
    minEdge,
    ...(maxEdge !== undefined && { maxEdge }),
    odds: "blended",
  },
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

/** The same as `bidFirst`, but the bid stands one price step below the offer. */
const bidBelowOffer = (rule: Rule): Rule => ({
  ...rule,
  order: {
    kind: "take",
    maxSlippage: 10,
    bidFirst: 5,
    bidAt: "below_offer",
  },
})

/**
 * The same bid, and what is left pays up to the last price that still has the rule's least
 * edge. For a small least edge: 10¢ more would pay many times what the trade can make.
 */
const bidBelowOfferUpToEdge = (rule: Rule): Rule => ({
  ...rule,
  order: ABOVE_98_BID_FIRST.order,
})

/** The same rule on odds from the numbers that are learned again each night (pricing/nightly.ts). */
function nightly(rule: Rule): Rule {
  const { entry } = rule
  if (entry.kind !== "edge") throw new Error("This rule reads no odds of ours.")
  return { ...rule, entry: { ...entry, numbers: "nightly" } }
}

/** The same rule, and each turn is decided only once the odds have the minute that ends there (live/minute-wait.ts). */
function waiting(rule: Rule): Rule {
  const { entry } = rule
  if (entry.kind !== "edge") throw new Error("This rule reads no odds of ours.")
  return { ...rule, entry: { ...entry, waitsForMinute: true } }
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
      {
        name: "Favorites with nightly numbers, bid just below the offer",
        note: "The side that costs 70¢ or more, by odds learned again each night. Waits one price step below the offer for 5 seconds first, then buys what is left for up to 10¢ more than it saw.",
        rule: nightly(bidBelowOffer(FAVORITES)),
      },
      {
        name: "Favorites with nightly numbers, edges from half a cent to 1 cent",
        note: "The side that costs 70¢ or more, when it looks 0.5¢ to 1¢ too cheap after the fee. Bids one price step below the offer for 5 seconds, then buys what is left while that edge is there.",
        rule: nightly(bidBelowOfferUpToEdge(withEdge(FAVORITES, 0.5, 1))),
      },
      {
        name: "Favorites with nightly numbers, waits for the newest minute",
        note: "The same as version 12, but each minute it waits up to a second until our odds have that minute's price. Tests on past days cannot tell the two apart, so they are compared on paper.",
        rule: waiting(nightly(bidBelowOffer(FAVORITES))),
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
  strategy(
    {
      id: "late-favorite",
      name: "Late favorite",
      note: "Bets that the side ahead late in a window stays ahead.",
    },
    [
      {
        name: "First version",
        note: "Buys the side ahead at 70¢ to 90¢ with two to five minutes left, then takes 4¢, stops at 6¢ or sells after 60 seconds.",
        rule: IDEAS["late-favorite"],
      },
    ]
  ),
  strategy(
    {
      id: "first-to-30",
      name: "First to 30¢",
      note: "Bets that the side that falls to 30¢ first comes back to 40¢.",
    },
    [
      {
        name: "First version",
        note: "Buys the side behind at 20¢ to 30¢ and sells it 10¢ higher, or holds it to the result.",
        rule: IDEAS["first-to-30"],
      },
    ]
  ),
  strategy(
    {
      id: "snap-back",
      name: "Snap back",
      note: "Bets that a sudden move of the contract went too far.",
    },
    [
      {
        name: "First version",
        note: "Buys against a move of 8¢ in a minute, then takes 5¢, stops at 5¢ or sells after 2 minutes.",
        rule: IDEAS["snap-back"],
      },
    ]
  ),
  strategy(
    {
      id: "follow-bitcoin",
      name: "Follow the price",
      note: "Bets that the contract follows a quick move of the coin a moment later.",
    },
    [
      {
        name: "First version",
        note: "Buys with a move of the coin's price within ten seconds, then takes 6¢, stops at 4¢, or sells after 60 seconds or when the signal turns.",
        rule: IDEAS["follow-bitcoin"],
      },
    ]
  ),
  strategy(
    {
      id: "after-a-big-window",
      name: "After a big window",
      note: "Bets that part of a large move comes back in the next window.",
    },
    [
      {
        name: "First version",
        note: "Buys against the last window's large move as the next one opens, then takes 10¢, stops at 10¢ or sells 60 seconds before the close.",
        rule: IDEAS["after-a-big-window"],
      },
    ]
  ),
  strategy(
    {
      id: "big-orders",
      name: "Follow big orders",
      note: "Bets that whoever buys large knows something.",
    },
    [
      {
        name: "First version",
        note: "Buys the side that large orders bought in the last minute, then takes 5¢, stops at 5¢, or sells after 2 minutes or when the signal turns.",
        rule: IDEAS["big-orders"],
      },
    ]
  ),
  strategy(
    {
      id: "both-sides",
      name: "Quote both sides",
      note: "Bets that bids on both sides both fill and earn the gap between them.",
    },
    [
      {
        name: "First version",
        note: "Waits at the best bid of both sides, then takes 2¢, stops at 4¢ or sells after 2 minutes.",
        rule: IDEAS["both-sides"],
      },
    ]
  ),
  strategy(
    {
      id: "early-dip",
      name: "Early dip under 10¢",
      note: "Bets that a side at 10¢ or less early in a window bounces.",
    },
    [
      {
        name: "First version",
        note: "Buys it in the first five minutes and sells it 6¢ higher, or holds it to the result.",
        rule: IDEAS["early-dip"],
      },
    ]
  ),
  strategy(
    {
      id: "early-drop",
      name: "Early dip after a fast drop",
      note: "Bets that a side that fell very fast to 10¢ or less bounces.",
    },
    [
      {
        name: "First version",
        note: "Buys it after a fall of 15¢ in a minute early in a window and sells it 6¢ higher.",
        rule: IDEAS["early-drop"],
      },
    ]
  ),
  strategy(
    {
      id: "long-shot",
      name: "Hourly long shot",
      note: "Bets that a cheap price level comes true more often than its price says.",
    },
    [
      {
        name: "First version",
        note: "Waits at the best bid for a side at 10¢ to 30¢ and holds it to the result.",
        rule: IDEAS["long-shot"],
      },
    ]
  ),
  strategy(
    {
      id: "hourly-learned-odds",
      name: "Hourly learned odds",
      note: "Bets on price levels that look cheap by our odds, as far as those odds were right before.",
    },
    [
      {
        name: "First version",
        note: "Buys a level that looks 1¢ too cheap after the fee and holds it to the result.",
        rule: IDEAS["hourly-learned-odds"],
      },
    ]
  ),
  strategy(
    {
      id: "above-98",
      name: "Favorites above 98¢",
      startShare: 0.5,
      note: "Buys the side that already costs more than 98¢ when ktrader's own odds rate it above its price. It wins almost every time, a cent or less each time. One loss takes back about a hundred wins.",
    },
    [
      {
        name: "Once a window",
        note: "Looks at the end of every minute, buys the first time the odds are good enough, and holds to the result. Pays more than the price it saw only while the edge is still there.",
        rule: ABOVE_98,
      },
      {
        name: "Once a window, bid just below the offer",
        note: "The same looks and the same odds. Waits one price step below the offer for 5 seconds first, then buys what is left while its price still has the edge. It buys once and holds to the result.",
        rule: ABOVE_98_BID_FIRST,
      },
      {
        name: "Once a window, out at 65¢",
        note: "Buys as version 2 does. Once the best bid for what it holds is at 65¢ or less, it sells everything and stays out of that window. A loss then costs a part of the stake in place of all of it.",
        rule: ABOVE_98_STOP_65,
      },
    ]
  ),
  strategy(
    {
      id: "ladder-above-98",
      name: "Hourly levels above 98¢",
      startShare: 0.25,
      note: "Buys the side of an hourly Bitcoin level that costs more than 98¢ when ktrader's own odds rate it above its price. It wins almost every time, a cent or less. One loss takes back about a hundred wins.",
    },
    [
      {
        name: "Once an hour",
        note: "Looks at four levels every minute in the last quarter of the hour. The first time one is good enough, it buys the best and holds to the result. Pays more only while the edge is still there.",
        rule: LADDER_ABOVE_98,
      },
    ]
  ),
  strategy(
    {
      id: PACE_TEST,
      name: "Test of the pace",
      note: "Two pairs of rules to compare on paper. In each pair one looks once a minute and one at every change of the market. Nobody knows yet whether looking faster earns more.",
    },
    [
      {
        name: "Buys once a minute",
        note: "The side that costs 70¢ or more, when it looks at least 1¢ too cheap after the fee. Looks at the end of every minute, buys once a window and holds to the result.",
        rule: ENTRIES_BY_TURN,
      },
      {
        name: "Buys at every change",
        note: "The same as version 1, and it looks at every change of the order book, every trade and every reading of the index.",
        rule: ENTRIES_BY_CHANGE,
      },
      {
        name: "Out at 50¢, looks once a minute",
        note: "Buys as version 1 does, with a bid below the offer for 5 seconds first. Once a minute it looks whether the bid for what it holds is at 50¢ or less, and then sells everything.",
        rule: EXITS_BY_TURN,
      },
      {
        name: "Out at 50¢, looks at every change",
        note: "The same as version 3. It looks at every change whether to sell, and it takes its first bid back as soon as the odds no longer beat its price.",
        rule: EXITS_BY_CHANGE,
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
 * What a bot gets that trades one strategy: ids of versions, best first, by what the
 * tests made after fees. A better version goes to the front.
 */
export const BEST_VERSIONS: readonly string[] = [
  "learned-odds@12",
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

/** One strategy of a setup. */
export interface SetupStrategy {
  /** Ids of versions, best first. A bot gets the first one that its engine can trade (`bestFor`). */
  versions: readonly string[]
  /** The symbol of the coin that it trades. `packages/kalshi/src/setup-parts.ts` finds the series by the market of its rule. */
  coin: string
  /** Its share of the stake. 1 is all of it. */
  share: number
  /** `share` is where its stake starts, and its own trades say where it goes (`PlanMarket.grows`). */
  grows?: true
}

/** Strategies that one bot trades side by side in one account. */
export interface StrategySetup {
  name: string
  /** What sets it apart, in plain words. */
  note: string
  strategies: readonly SetupStrategy[]
}

const FAVORITES_BY_NIGHT = ["learned-odds@12", "learned-odds@10"]
const OF_BITCOIN: readonly SetupStrategy[] = [
  { versions: FAVORITES_BY_NIGHT, coin: "BTC", share: 1 },
  {
    versions: ["above-98@2", "above-98@1"],
    coin: "BTC",
    share: 0.5,
    grows: true,
  },
]
const OF_OTHER_COINS = ["ETH", "SOL", "XRP"].map((coin): SetupStrategy => ({
  versions: FAVORITES_BY_NIGHT,
  coin,
  share: 0.25,
  grows: true,
}))

/**
 * What the Strategies page offers each bot under "Setups", our best first. One press opens a
 * new paper account on any of them, or gives its strategies to the bot with real money. To
 * offer another one, add it here. All begin with the same strategy: a test is made on the
 * days of the first one (`runSetBacktest`), so their K scores can be compared.
 */
export const BEST_SETUPS: readonly StrategySetup[] = [
  {
    name: "Four coins, seven strategies",
    note: "Bitcoin with four rules: the favorites, their smaller edges, the favorites above 98¢, and the hourly levels above 98¢. Ethereum, Solana, and XRP with the favorites. The parts that are less sure start small. Each one that earns what it promised grows to a whole stake, and one that does not shrinks to nothing.",
    strategies: [
      ...OF_BITCOIN,
      // After the main rule, which so takes the stake where both would buy.
      { versions: ["learned-odds@13"], coin: "BTC", share: 0.25, grows: true },
      {
        versions: ["ladder-above-98@1"],
        coin: "BTC",
        share: 0.25,
        grows: true,
      },
      ...OF_OTHER_COINS,
    ],
  },
  {
    name: "Four coins, five strategies",
    note: "Bitcoin with the favorites and the ones above 98¢, and Ethereum, Solana, and XRP with the favorites. The parts that are less sure start small. Each one that earns what it promised grows to a whole stake, and one that does not shrinks to nothing.",
    strategies: [...OF_BITCOIN, ...OF_OTHER_COINS],
  },
  {
    name: "Bitcoin, both rules",
    note: "The favorites with a whole stake, and the ones above 98¢ with half to start. That half grows or shrinks with what it earns.",
    strategies: OF_BITCOIN,
  },
  {
    name: "Bitcoin favorites only",
    note: "One strategy with the whole stake.",
    strategies: [{ versions: BEST_VERSIONS, coin: "BTC", share: 1 }],
  },
]

/** Null for an id that is not in the list. */
export const findStrategy = (id: string): CatalogStrategy | null =>
  STRATEGIES.find((one) => one.id === id) ?? null

/** "Learned odds 2", for a sentence. */
export const shortVersionName = ({
  strategyId,
  n,
}: Pick<CatalogVersion, "strategyId" | "n">): string =>
  `${findStrategy(strategyId)?.name ?? strategyId} ${n}`

/** What a version is called where its strategy does not stand next to it, for example "Learned odds 2: every minute". */
export const versionName = (version: CatalogVersion): string =>
  `${shortVersionName(version)}: ${version.name.charAt(0).toLowerCase()}${version.name.slice(1)}`
