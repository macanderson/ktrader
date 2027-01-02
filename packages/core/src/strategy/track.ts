/**
 * The track of a strategy: day by day what a bot made with it on one series, beside what
 * its test had shown before that day began. The app writes a line down for every day that
 * a bot traded (`@ktrader/live/jobs/track`), so that a test that is made again later
 * cannot change what was known at the time.
 *
 * Both sides are averages for one contract, in price units. A price unit times a hundredth
 * of a contract is a millionth of a dollar, so an average times what a bot bought is money.
 */
import type { BacktestStats } from "../backtest"
import type { BotSide } from "../bot"
import type { TradeTally } from "../records/bot-trades"
import { type DayTally, summarizeDays } from "../sim/stats"
import type { Micros } from "../units"
import {
  accountsOf,
  compareWithTest,
  liveDays,
  talliesByStrategy,
} from "./compare"
import type { AccountRun, Comparison } from "./compare"
import { runAndLeg } from "./run-legs"

/** What a test had shown about one contract when a day began. */
export type KnownTest = Pick<
  BacktestStats,
  "trades" | "days" | "net" | "margin"
>

/** What one bot made with one strategy on one series, and nothing about a test. */
export interface TradedDay {
  side: BotSide
  /**
   * The bot's id on the list. Left out for the two from before the list, whose id is their side: so
   * their lines stay as they were written before every bot had its own. Read it with `botOfLine`.
   */
  bot?: string
  /** `bodyHash` of its rule. */
  strategy: string
  series: string
  /** The runs that traded it that day. A line with a run that was deleted since counts nowhere. */
  runs: string[]
  /** Its trades with a result, by the New York day of their last fill. */
  live: DayTally
}

export interface TrackLine extends TradedDay {
  /** By the days before `live.day`. Null when no such day was tested. */
  test: KnownTest | null
  /** The K Profit Score of the night before. Null for a line that was written later, and without a score. */
  profit: number | null
  /** By which way of scoring `profit` was made (`SCORING` in `../sim/scoring.ts`). Missing without a score, and in a line from before this was written down. */
  scoring?: number
}

/** The id on the list of the bot that a line is about. */
export const botOfLine = ({ bot, side }: Pick<TradedDay, "bot" | "side">) =>
  bot ?? side

/** Tells a line from every other one. */
export const trackKey = (line: TradedDay): string =>
  `${line.live.day} ${botOfLine(line)} ${line.strategy} ${line.series}`

/**
 * What the runs of one bot made, a line for each strategy, series and day.
 *
 * @param runs Every strategy of a run as a run of its own (`legRuns`), and so are `tallies`.
 * @param bot Its id on the list. Left out for the bot from before the list on that side.
 */
export function tradedDays(
  side: BotSide,
  runs: readonly AccountRun[],
  tallies: readonly (TradeTally & { runId: string })[],
  seriesOf: (ticker: string) => string,
  bot: string = side
): TradedDay[] {
  const lines: TradedDay[] = []
  const accountOf = accountsOf(runs)
  for (const [strategy, group] of talliesByStrategy(runs, tallies)) {
    const bySeries = new Map<string, typeof group>()
    for (const tally of group) {
      const series = seriesOf(tally.ticker)
      const own = bySeries.get(series)
      if (own) own.push(tally)
      else bySeries.set(series, [tally])
    }
    for (const [series, own] of bySeries) {
      const runsOn = runsByDay(own)
      for (const live of liveDays(own, accountOf))
        lines.push({
          side,
          ...(bot !== side && { bot }),
          ...{ strategy, series },
          runs: [...(runsOn.get(live.day) ?? [])].sort(),
          live,
        })
    }
  }
  return lines
}

/** Which runs traded on each day. A market that two runs traded is one trade, and belongs to both. */
function runsByDay(
  tallies: readonly (TradeTally & { runId: string })[]
): Map<string, Set<string>> {
  const markets = new Map<string, (TradeTally & { runId: string })[]>()
  for (const tally of tallies)
    markets.set(tally.ticker, [...(markets.get(tally.ticker) ?? []), tally])
  const found = new Map<string, Set<string>>()
  for (const own of markets.values())
    for (const { day } of liveDays(own)) {
      const runs = found.get(day) ?? new Set()
      for (const { runId } of own) runs.add(runAndLeg(runId).runId)
      found.set(day, runs)
    }
  return found
}

/** What the days of a test had shown when `day` began. Null when none of them came before it. */
export function testBefore(
  days: readonly DayTally[],
  day: string
): KnownTest | null {
  const before = days.filter((one) => one.day < day)
  if (before.length === 0) return null
  const stats = summarizeDays(before)
  return {
    trades: stats.trades,
    days: stats.days,
    net: stats.net,
    margin: stats.margin,
  }
}

/** Money that a bot made beside what the tests had promised for the same contracts. */
export interface Against {
  made: Micros
  promised: Micros
}

/** All days of one strategy on one series with one bot. */
export interface Track {
  side: BotSide
  /** Its id on the list. */
  bot: string
  strategy: string
  series: string
  live: BacktestStats
  /** What the test had shown when the newest of these days began. */
  test: KnownTest | null
  comparison: Comparison
  /** By the days that had a test. Null when none had. */
  against: Against | null
  /** The same added up from the first day on, a point for each of those days. */
  curve: ({ day: string } & Against)[]
  /** The first and the newest day with a trade. */
  from: string
  through: string
}

/** One `Track` for each bot, strategy and series, the one that traded last first. */
export function tracksOf(lines: readonly TrackLine[]): Track[] {
  const groups = new Map<string, TrackLine[]>()
  for (const line of [...lines].sort((a, b) =>
    a.live.day < b.live.day ? -1 : 1
  )) {
    const key = `${botOfLine(line)} ${line.strategy} ${line.series}`
    groups.set(key, [...(groups.get(key) ?? []), line])
  }
  return Array.from(groups.values(), trackOf)
    .filter((track) => track !== null)
    .sort((a, b) => (a.through > b.through ? -1 : 1))
}

/**
 * Several tracks as one: what they made and what their tests had promised, added up from the
 * first day of any of them on. A track without a trade on a day stays where it was.
 */
export function curveOf(
  tracks: readonly Pick<Track, "curve">[]
): Track["curve"] {
  const days = new Map<string, Against>()
  for (const { curve } of tracks)
    curve.forEach(({ day, made, promised }, at) => {
      const before = curve[at - 1]
      const sum = days.get(day) ?? { made: 0, promised: 0 }
      days.set(day, {
        made: sum.made + made - (before?.made ?? 0),
        promised: sum.promised + promised - (before?.promised ?? 0),
      })
    })
  let [made, promised] = [0, 0]
  return [...days]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, sum]) => {
      made += sum.made
      promised += sum.promised
      return { day, made, promised }
    })
}

function trackOf(lines: readonly TrackLine[]): Track | null {
  const [first, last] = [lines[0], lines.at(-1)]
  if (!first || !last) return null
  const { side, strategy, series } = first
  const live = summarizeDays(lines.map((line) => line.live))
  const test = lines.findLast((line) => line.test !== null)?.test ?? null
  const curve: Track["curve"] = []
  for (const { live: day, test: known } of lines) {
    if (known === null) continue
    const before = curve.at(-1)
    curve.push({
      day: day.day,
      made: (before?.made ?? 0) + day.pnl,
      promised: (before?.promised ?? 0) + Math.round(known.net * day.qty),
    })
  }
  const end = curve.at(-1)
  return {
    ...{ side, bot: botOfLine(first), strategy, series, live, test, curve },
    comparison: compareWithTest(live, test),
    against: end ? { made: end.made, promised: end.promised } : null,
    from: first.live.day,
    through: last.live.day,
  }
}
