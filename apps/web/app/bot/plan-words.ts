/**
 * What the Bot page says about a plan of several strategies: the name of each
 * one, the coins it trades, each coin's share of the stake, what each one made,
 * and what a change of the plan will do. No markup.
 */
import type { Micros, Rule } from "@ktrader/core"
import { moneyOf } from "@ktrader/core/bot"
import { DEFAULT_MONEY } from "@ktrader/core/money"
import { sharePercent } from "@ktrader/core/edge-track"
import {
  growsFrom,
  type LegStatus,
  type PlanLeg,
  type PlanMarket,
} from "@ktrader/core/plan-legs"
import {
  bodyHash,
  type CatalogVersion,
  findVersion,
  versionName,
  versionOf,
} from "@ktrader/core/strategy/catalog"
import { dollars } from "@ktrader/ui/lib/format"

import { marketName, nameInSentence } from "../strategies/markets"
import type { BotReading } from "./api"
import type { SetLeg } from "./plan-set"
import { paperRunOf } from "./reading"
import { paidDollars } from "./small-money"

const OWN_RULE = "A rule of your own"

/** "Learned odds 2: every minute" for a version of the catalog. */
export function legName(rule: Rule): string {
  const version = versionOf(rule)
  return version ? versionName(version) : OWN_RULE
}

/** "50%" for half the stake. One decimal at most, and none where it would be a zero. */
export const shareWords = (share: number): string =>
  `${Number((share * 100).toFixed(1))}%`

/**
 * The share of one coin of a strategy: "25% of the stake". For a part that grows
 * it is "25% of the stake to start", and once the bot's run says where it is,
 * "Stake now 44%, began at 25%".
 */
export function stakeWords(
  market: PlanMarket,
  told: LegStatus | null = null
): string {
  const { series, share, grows } = market
  const words = `${shareWords(share)} of the stake`
  if (growsFrom(market) === 1) return words
  const isRunning = told?.markets.some(
    (one) => one.series === series && one.share === share && one.grows === grows
  )
  // A strategy has one reading, of its first part that grows. It is also right for a part that began at the same share.
  const read = told?.markets.find((one) => growsFrom(one) < 1)
  const edge = isRunning && read?.share === share ? told?.edge : null
  if (!edge) return `${words} to start`
  // The bot's own reading. While the stakes do not follow it, the bot buys the share it began with.
  const now = edge.follows ? edge.share : share
  const nowWords = now >= 1 ? "100%" : now <= 0 ? "nothing" : sharePercent(now)
  return `Stake now ${nowWords}, began at ${shareWords(share)}`
}

/** "Bitcoin, Ethereum, and Solana". */
export const listed = (names: readonly string[]): string =>
  names.length < 3
    ? names.join(" and ")
    : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`

/** A strategy of a plan, as far as the name of what it trades needs it. */
interface Traded {
  /** Null for a rule that is not known here. Then the name does not say which part of an hour it trades. */
  rule: Pick<Rule, "market"> | null
  markets: readonly PlanMarket[]
}

/** "Bitcoin and Ethereum": what these strategies trade, each thing once, for the middle of a sentence. */
export const coinsOf = (legs: readonly Traded[]): string =>
  listed([
    ...new Set(
      legs.flatMap(({ rule, markets }) =>
        markets.map(({ series }) => nameInSentence(marketName(series, rule)))
      )
    ),
  ])

/** One line for the whole plan: "Favourites 1: every minute on Bitcoin and Ethereum", or "3 strategies". */
export function setName(legs: readonly PlanLeg[]): string {
  const [only] = legs
  if (only === undefined) return "No strategy"
  if (legs.length > 1) return `${legs.length} strategies`
  return `${legName(only.rule)} on ${coinsOf(legs)}`
}

const sameMarkets = (
  one: readonly PlanMarket[],
  other: readonly PlanMarket[]
): boolean =>
  one.length === other.length &&
  one.every(
    ({ series, share, grows }, at) =>
      other[at]?.series === series &&
      other[at]?.share === share &&
      other[at]?.grows === grows
  )

/**
 * What the bot says of one strategy of the plan. Only while its run trades that
 * very rule under that name: another rule under the same name is another
 * strategy, and what it made is not this one's result.
 */
export const runningLeg = (
  leg: Pick<PlanLeg, "id" | "rule">,
  running: readonly LegStatus[]
): LegStatus | null =>
  running.find(
    ({ id, strategy }) => id === leg.id && strategy === bodyHash(leg.rule)
  ) ?? null

/** Whether a run trades the strategies of a plan as they are: the same names, rules, coins, and shares, in the same order. */
export const runsSet = (
  legs: readonly PlanLeg[],
  running: readonly LegStatus[]
): boolean =>
  legs.length === running.length &&
  legs.every((leg, at) => {
    const told = running[at]
    return (
      told !== undefined &&
      told.id === leg.id &&
      told.strategy === bodyHash(leg.rule) &&
      sameMarkets(leg.markets, told.markets)
    )
  })

/** The version of the catalog that a command names. Null for a rule of the owner's own. */
const versionNamed = (strategy: string): CatalogVersion | null =>
  findVersion(strategy.replace(/^version:/, ""))

/**
 * What a command assigned, for the list of commands: "Learned odds 2: every
 * minute on Bitcoin", or "3 strategies on Bitcoin, Ethereum, and Solana".
 */
export function sentName(legs: readonly SetLeg[]): string {
  const [only] = legs
  if (only === undefined) return "no strategy"
  const coins = coinsOf(
    legs.map(({ strategy, markets }) => ({
      rule: versionNamed(strategy)?.rule ?? null,
      markets,
    }))
  )
  const version = versionNamed(only.strategy)
  const name = version ? versionName(version) : "a rule of your own"
  const what = legs.length > 1 ? `${legs.length} strategies` : name
  return coins === "" ? what : `${what} on ${coins}`
}

/** What to do about a bot from before there were plans of several strategies. */
export const OLD_FOR_SETS =
  "The bot on your server is an older version that trades one strategy on Bitcoin with the whole stake. Update the bot on its server, then assign these strategies here."

/** What to do about a bot from before there were parts that grow (`PlanMarket.grows`). */
export const OLD_FOR_GROWTH =
  'The bot on your server is an older version that cannot let a part of the stake grow. Press "Move both bots" on the Bot page first, then assign these strategies here.'

/**
 * What a strategy made since its run started, after fees: "Made $1.23 after
 * $0.10 in fees", "Lost $0.50 after $0.10 in fees", or "No result yet".
 */
export function madeWords(pnl: Micros, fees: Micros): string {
  if (pnl === 0 && fees === 0) return "No result yet"
  const after = fees === 0 ? "" : ` after ${paidDollars(fees)} in fees`
  if (pnl === 0) return `Made nothing${after}`
  return `${pnl > 0 ? "Made" : "Lost"} ${paidDollars(Math.abs(pnl))}${after}`
}

type PaperRunBot = Pick<BotReading, "control" | "status">

/** What is still there once the paper run has ended. A bot from before `endedPaperRuns` forgets what it counted. */
export function paperRunLeaves(reading: PaperRunBot): string {
  const record = paperRunOf(reading)?.record ?? null
  if (record === null || record.totals.orders === 0)
    return "The trade record stays."
  return reading.status?.endedPaperRuns === undefined
    ? "The trade record stays. The count and the verdicts of the run go, because this version of the bot does not keep them."
    : "The result of the run and the trade record stay under History."
}

/**
 * What a start on a strategy, or another strategy, does to the paper run that is on
 * (`armBot`, `assignPlan` and `startOver` in `@ktrader/db`). Null while none is.
 */
export const endsPaperRunWords = (reading: PaperRunBot): string | null =>
  paperRunOf(reading) === null
    ? null
    : `This ends the paper run, which cannot be taken up again, and opens a new paper account with ${dollars(DEFAULT_MONEY.bankroll, 0)} and the standard trading settings. ${paperRunLeaves(reading)}`

/** What a change of the bot's strategies will do, said before it is done. A paragraph each. */
export function planEditWords({
  sizedBy,
  trades,
  whenOff = "The next start trades them.",
  paperRunEnds,
}: {
  /** What sizes a trade before its share is taken: the owner's stake by the edge, another of the owner's sizes, or the size in each rule. */
  sizedBy: "edge" | "settings" | "rule"
  /** Whether the bot may trade right now. */
  trades: boolean
  /** What is said of a bot that may not. */
  whenOff?: string
  /** `endsPaperRunWords`. */
  paperRunEnds: string | null
}): string[] {
  return [
    "Each strategy trades one coin with its own orders. The page shows what each one made and how much of its edge arrived.",
    `The share is taken of ${sizedBy === "rule" ? "the size that is written in the rule" : "what your trading settings stake on one trade"}: at 50% a trade is half as large. The shares can add up to more or less than 100%.`,
    ...(sizedBy === "edge"
      ? [
          "Strategies that buy the same side of one market share one stake there, because one result pays or takes them all.",
        ]
      : []),
    trades
      ? "The bot changes over within seconds. Each strategy goes on with what it holds, and what a removed strategy holds stays open until its result."
      : whenOff,
    ...(paperRunEnds === null ? [] : [paperRunEnds]),
  ]
}

/** The same for the bot as the page reads it. */
export function planEditLines(
  reading: Pick<BotReading, "control" | "status" | "permission">,
  whenOff?: string
): string[] {
  const { control, permission } = reading
  const paperRunEnds = endsPaperRunWords(reading)
  // The account that opens when the paper run ends has the settings that a new account starts with.
  const money = paperRunEnds === null ? moneyOf(control) : DEFAULT_MONEY
  return planEditWords({
    sizedBy:
      money === null
        ? "rule"
        : money.sizing.kind === "kelly"
          ? "edge"
          : "settings",
    trades: permission.ok,
    whenOff,
    paperRunEnds,
  })
}
