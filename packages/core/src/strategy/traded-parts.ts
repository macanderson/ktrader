/**
 * What each strategy made on each series of contracts, as parts of one whole: the
 * profit and the fees of all parts together are those of all trades, to the
 * micro-dollar. A trade that no strategy can be named for is a part too, of its
 * own series and without a strategy.
 *
 * The core does not know what a series is about. Whoever shows the parts puts
 * them under their class, asset and kind of contract.
 */
import type { BotPlan } from "../bot"
import type { RunMode } from "../orders"
import { legsOf } from "../plan-legs"
import type { DefaultSeries, PlanMarket } from "../plan-legs"
import { mergeTallies, tradeOf, tradeStats } from "../records/bot-trades"
import type { TradeStats, TradeTally } from "../records/bot-trades"
import type { Rule } from "../rule"
import type { Micros } from "../units"
import { parseRule } from "../rules/schema"
import { bodyHash } from "./catalog"
import { talliesByStrategy } from "./compare"
import { legRuns } from "./run-legs"
import type { LegTally } from "./run-legs"

/** One strategy on one series of contracts. */
export interface TradedPart {
  /** `bodyHash` of its rule. Null for the trades that no strategy can be named for. */
  strategy: string | null
  rule: Rule | null
  series: string
  /** What the plan gives it there. Null when it is not in the plan any more. */
  market: PlanMarket | null
  /** Trades with a result. One market is one trade, for each strategy that bought there. */
  trades: number
  /** Trades whose result is not known yet. They are in no other number here. */
  waiting: number
  wins: number
  /** From 0 to 1. Null without a trade that has a result. */
  winRate: number | null
  /** Profit after fees. */
  net: Micros
  fees: Micros
}

type Made = Pick<
  TradedPart,
  "trades" | "waiting" | "wins" | "winRate" | "net" | "fees"
>

const madeOf = ({
  settled,
  waiting,
  wins,
  winRate,
  net,
  fees,
}: TradeStats): Made => ({
  trades: settled,
  waiting,
  wins,
  winRate,
  net,
  fees,
})

const NOTHING: Made = {
  trades: 0,
  waiting: 0,
  wins: 0,
  winRate: null,
  net: 0,
  fees: 0,
}

const statsOf = (tallies: readonly TradeTally[]): TradeStats =>
  tradeStats(mergeTallies(tallies).map(tradeOf))

/** The fills of each series by themselves. */
function bySeries(
  tallies: readonly TradeTally[],
  seriesOf: (ticker: string) => string
): Map<string, TradeTally[]> {
  const found = new Map<string, TradeTally[]>()
  for (const tally of tallies) {
    const series = seriesOf(tally.ticker)
    const group = found.get(series)
    if (group) group.push(tally)
    else found.set(series, [tally])
  }
  return found
}

/** `bodyHash` of a rule. Null for one from long ago that this version cannot read. */
const strategyOf = (rule: Rule): string | null =>
  parseRule(rule).ok ? bodyHash(rule) : null

/** What `tallies` hold beyond the parts of a series: trades of a strategy or a run that nobody can name any more. */
function restOf(
  tallies: readonly TradeTally[],
  named: readonly TradeTally[],
  parts: readonly Made[]
): Made | null {
  const whole = statsOf(tallies)
  const known = new Set(named.map(({ ticker }) => ticker))
  const others = statsOf(tallies.filter(({ ticker }) => !known.has(ticker)))
  const sum = (key: "net" | "fees"): Micros =>
    parts.reduce((total, one) => total + one[key], 0)
  const net = whole.net - sum("net")
  const fees = whole.fees - sum("fees")
  return net === 0 && fees === 0 && others.settled + others.waiting === 0
    ? null
    : { ...madeOf(others), net, fees }
}

/**
 * Every strategy on every series that it trades now or has traded, the plan's own
 * first and in its order, then the others by what they traded last, then what no
 * strategy can be named for.
 *
 * @param plan What the bot trades now, or null when nobody can tell. A part of it is there before its first trade.
 * @param runs The runs with the plan of each. A trade of a run that is not among them has no strategy.
 * @param tallies The fills of those runs, a line for each strategy and market (`listLegTallies`).
 */
export function tradedParts({
  plan,
  defaults,
  runs,
  tallies,
  seriesOf,
}: {
  plan: BotPlan | null
  defaults: DefaultSeries
  runs: readonly {
    id: string
    mode: RunMode
    plan: BotPlan
    startedTs: number
  }[]
  tallies: readonly LegTally[]
  /** The series that a market belongs to, read off its ticker. */
  seriesOf: (ticker: string) => string
}): TradedPart[] {
  const parts: TradedPart[] = []
  const partOf = (strategy: string, series: string): TradedPart | undefined =>
    parts.find((one) => one.strategy === strategy && one.series === series)
  for (const { rule, markets } of plan ? legsOf(plan, defaults) : [])
    for (const market of markets) {
      const strategy = strategyOf(rule)
      if (strategy === null) continue
      const { series } = market
      const known = partOf(strategy, series)
      // A set may name one strategy twice, on the same series too. Together they stake both shares.
      if (known?.market)
        known.market = {
          ...known.market,
          share: known.market.share + market.share,
        }
      else parts.push({ strategy, rule, series, market, ...NOTHING })
    }
  const split = legRuns(runs, tallies)
  const ruleOf = new Map(
    split.runs.map(({ rule }) => [strategyOf(rule), rule] as const)
  )
  const named = new Map<string, TradeTally[]>()
  const gone: { last: number; part: TradedPart }[] = []
  for (const [strategy, own] of talliesByStrategy(split.runs, split.tallies))
    for (const [series, group] of bySeries(own, seriesOf)) {
      named.set(series, [...(named.get(series) ?? []), ...group])
      const made = madeOf(statsOf(group))
      const known = partOf(strategy, series)
      if (known) Object.assign(known, made)
      else
        gone.push({
          last: Math.max(...group.map(({ ts }) => ts)),
          part: {
            ...{ strategy, rule: ruleOf.get(strategy) ?? null, series },
            ...{ market: null, ...made },
          },
        })
    }
  parts.push(...gone.sort((a, b) => b.last - a.last).map(({ part }) => part))
  for (const [series, whole] of bySeries(tallies, seriesOf)) {
    const rest = restOf(
      whole,
      named.get(series) ?? [],
      parts.filter((one) => one.series === series)
    )
    if (rest)
      parts.push({ strategy: null, rule: null, series, market: null, ...rest })
  }
  return parts
}
