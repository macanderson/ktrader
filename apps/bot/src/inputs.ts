/** What the odds rest on besides the stream: what is said about it, and how the calendar is read. */
import type { CalendarEvent } from "@ktrader/core"
import type { TradedLeg } from "@ktrader/core/plan-legs"
import { numbersOf } from "@ktrader/core/pricing/nightly"
import type { Numbers } from "@ktrader/core/pricing/nightly"
import { HISTORY_MINUTES, isOutdated } from "@ktrader/core/pricing/volatility"
import { isLadder } from "@ktrader/core/rules/ladder"
import { isTradingMinute } from "@ktrader/core/trading-hours"
import type { DocumentStore } from "@ktrader/db"
import type { Coin } from "@ktrader/kalshi/coins"
import { PAST_SERIES } from "@ktrader/live/bars"
import type { MinuteHistory } from "@ktrader/live/history"
import { loadNewsDocument } from "@ktrader/live/jobs/news"
import { isUntaught } from "@ktrader/live/trust"
import type { Learning } from "@ktrader/live/trust"

import type { Log } from "./log"

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
/** Contracts close all day long, and a pause of the exchange takes hours. Learning that is behind by more has stopped. */
export const LEARNING_OLD_MS = 36 * HOUR_MS

/**
 * What is wrong with a coin's last hours. A source that fails does not fail the read
 * (`createMinuteHistory`), and one that others stand in for is nothing to tell. It is
 * when too few minutes of trading came, or old ones, for the engine to start from.
 */
export function hoursNews(
  { closes, statuses }: Pick<MinuteHistory, "closes" | "statuses">,
  { tradingHours }: Pick<Coin, "tradingHours">,
  now: number
): string | null {
  const failed = statuses.flatMap(({ label, error }) => (error ? [label] : []))
  if (failed.length === 0) return null
  const traded = closes.filter(({ ts }) => isTradingMinute(tradingHours, ts))
  const last = traded.at(-1)
  const isEnough =
    traded.length >= HISTORY_MINUTES &&
    last !== undefined &&
    !isOutdated({ last, tradingHours }, now)
  return isEnough
    ? null
    : `Too little came for a forecast, so there may be no odds. Failed: ${failed.join("; ")}.`
}

/**
 * Hands over the dates of the calendar each time they can be read, and answers what is
 * wrong. A calendar that is damaged or gone takes no dates away: a rule that stays out
 * around news would buy inside a quiet time that was known a minute before. One that
 * was never written is no problem.
 */
export function createNewsReader(
  store: DocumentStore,
  hand: (events: CalendarEvent[]) => void
): () => Promise<string | null> {
  let hasRead = false
  return async () => {
    const { value, etag } = await loadNewsDocument(store)
    if (value) {
      hasRead = true
      hand(value.events)
      return null
    }
    if (etag === null && !hasRead) return null
    return `It is missing or cannot be read. ${hasRead ? "The dates read before still hold." : "No dates of news are known."}`
  }
}

const seriesOf = (legs: readonly TradedLeg[]): string[] =>
  legs.flatMap(({ markets }) => markets.map(({ series }) => series))

/**
 * The series that these strategies trade by the same numbers behind their odds
 * (`numbersOf`), as far as something is learned about them, each once. Nothing is about
 * ranges. A ladder rule goes by our own odds alone and misses nothing that is learned.
 */
export function seriesLearned(
  legs: readonly TradedLeg[],
  numbers?: Numbers
): string[] {
  const traded = seriesOf(
    legs.filter(({ rule }) => numbersOf(rule) === numbers && !isLadder(rule))
  )
  return PAST_SERIES.filter((one) => traded.includes(one))
}

/** The series that ladder rules trade by the nightly numbers, each once. The night is all that they need: `nightsFor` in `live/engine.ts` of the core. */
export const seriesOnNight = (legs: readonly TradedLeg[]): string[] => [
  ...new Set(
    seriesOf(
      legs.filter(({ rule }) => numbersOf(rule) === "nightly" && isLadder(rule))
    )
  ),
]

export const minuteOf = (ts: number): string =>
  `${new Date(ts).toISOString().slice(0, 16).replace("T", " ")} UTC`

/** One sentence for each `traded` series whose learning has stopped, or goes on without a finished market. */
export const oldLearning = (
  { through, taughtDay }: Pick<Learning, "through" | "taughtDay">,
  traded: readonly string[],
  now: number
): string[] =>
  traded.flatMap((series) => {
    const ts = through[series]
    if (ts === undefined) return []
    if (now - ts > LEARNING_OLD_MS)
      return [
        `Nothing new was learned about ${series} since ${minuteOf(ts)}. The web app's minute job does the learning, and the bot's server does it when that job is hours late. Until one of them has caught up, the bot trades on with the old weights. Look at the web app's scheduled jobs.`,
      ]
    const day = taughtDay[series]
    return day !== undefined && isUntaught(series, ts, day)
      ? [
          `No finished market has taught anything about ${series} since ${new Date(day * DAY_MS).toISOString().slice(0, 10)}, although its learning goes on. The bot trades on with the old weights. Either Kalshi has had no such market with trades, or ktrader can no longer read what it answers.`,
        ]
      : []
  })

/**
 * What is wrong with what was learned, as one sentence. Null when all is well. A
 * series whose document is gone or damaged is left out of the read, and then its
 * odds fall back to Kalshi's price and the rule hardly buys there. A series that is
 * `traded` is also named when its learning has stopped or takes in no market: the
 * weights are what follows an edge that slips. It is a report, and the bot trades on.
 */
export function learnedNews(): (
  read: Pick<Learning, "learned" | "through" | "taughtDay">,
  traded: readonly string[],
  now: number
) => string | null {
  const known = new Set<string>()
  return ({ learned, through, taughtDay }, traded, now) => {
    for (const series of Object.keys(learned)) known.add(series)
    if (known.size === 0)
      return "Nothing that was learned could be found, so the odds stay close to Kalshi's price and the rule hardly buys."
    for (const series of traded) known.add(series)
    const gone = [...known].filter((series) => !(series in learned))
    const problems = oldLearning({ through, taughtDay }, traded, now)
    if (gone.length > 0)
      problems.unshift(
        `What was learned about ${gone.join(" and ")} is gone or damaged. The odds there fall back to Kalshi's price, so the rule hardly buys.`
      )
    return problems.length === 0 ? null : problems.join(" ")
  }
}

/** Says that an input fails, once an hour while it does, and that it works again. */
export function inputNews(
  log: Log,
  name: string
): (problem: string | null, now: number) => void {
  let toldAt: number | null = null
  return (problem, now) => {
    if (problem === null) {
      if (toldAt !== null)
        log("info", `${name} can be read again.`, { event: "inputs_read" })
      toldAt = null
      return
    }
    if (toldAt !== null && now - toldAt < HOUR_MS) return
    toldAt = now
    log("warn", `${name}: ${problem}`, { event: "inputs_failed" })
  }
}
