/**
 * One UTC day of the judge: replays every candidate on the finished markets of its
 * series, and hands its rounds to candidate-judge.ts in the order of their closes.
 *
 * A candidate is replayed as the bot would trade it (`playWindow`), at one contract an
 * order, with the trust that our own odds had when the market opened, and out of the
 * market around news when its rule asks for that. A saved day holds less than a bot
 * sees, so a replay is not all that a bot would have traded (more: sim/replay.ts):
 *  - The rule looks once a minute, at the end of a bar. A bot looks all the time. One that
 *    acts between two bars gets no place (`candidateRuleProblem` in packages/live/src/candidate-door.ts),
 *    and none that goes by large orders: the bars do not hold them.
 *  - An order meets the price that the rule saw, as if every move inside a bar came
 *    after it. That is the kind end.
 *  - An order fills whole. The bars do not say how much was on offer.
 *  - Every series charges the usual fees (`STANDARD_FEES`).
 *  - The odds always have the minute that has just ended, so a rule that waits for it
 *    (`entry.waitsForMinute`) trades here as one that does not.
 *
 * What counts is decided before a replay, and never by what a market did:
 *  - A market counts by its opening alone (`countsInRound`).
 *  - A day counts for a candidate only when every market of it can be replayed as the
 *    rule would have traded it. Whoever calls this says for each series what is not at
 *    hand (`SeriesDay.leftOut`), from what the store holds and before it knows a trade.
 *    A candidate with one such series takes no round on that day, in none of its
 *    series: a round without one of them would be a test of another set of markets.
 *
 * Nothing here reads a clock or a store.
 */
import type { BacktestTrade, MarketBars } from "../backtest"
import type { Trust } from "../learning/trust"
import { isEnding } from "../market"
import type { Numbers } from "../pricing/nightly"
import type { Rule, Sizing } from "../rule"
import { plainRule } from "../rules/trade-hash"
import { toRule } from "../strategy/body"
import { readBody } from "../strategy/upgrade"
import { playWindow } from "../strategy/window"
import type { Price } from "../units"
import { countsInRound, judgeMoment, repeatsAmong } from "./candidate-judge"
import type {
  CandidateRound,
  IsRepeat,
  JudgedCandidate,
} from "./candidate-judge"
import type { CandidateEntry } from "./candidate-list"

/** What the judge needs of one entry of the list to replay it. */
export interface CandidatePlan {
  /** `CandidateEntry.place`. */
  place: number
  /** `CandidateEntry.bodyHash`. Two candidates with one body trade the same, so they share a replay. */
  bodyHash: string
  /** The entry's rule at one contract an order. */
  rule: Rule
  /** `CandidateEntry.series`. */
  series: readonly string[]
  /** `CandidateEntry.line`. */
  line: Price
}

/** A candidate is replayed at one contract an order, whatever size a bot would give its rule. */
export const CANDIDATE_SIZE: Sizing = { kind: "contracts", contracts: 1 }

/**
 * What the judge needs of an entry. Null for a rule that this version cannot read: a
 * newer ktrader wrote it down.
 */
export function candidatePlanOf({
  place,
  body,
  bodyHash,
  series,
  line,
}: Pick<
  CandidateEntry,
  "place" | "body" | "bodyHash" | "series" | "line"
>): CandidatePlan | null {
  const read = readBody(body)
  if (!read.ok) return null
  return {
    place,
    bodyHash,
    rule: toRule(read.body, CANDIDATE_SIZE),
    series,
    line,
  }
}

/**
 * What a replay of a rule reads beside the prices of its market. It decides what has
 * to be at hand before a day counts for the rule.
 */
export interface RuleNeeds {
  /** The numbers behind the odds of ours that it reads: `numbersOf`. A rule that reads none asks for the fixed ones, which every saved market has. */
  numbers: Numbers
  /** Whether it reads how far those odds were trusted. */
  trust: boolean
  /** Whether it stays out around scheduled news. */
  news: boolean
}

/**
 * A kind of entry that is new does not compile here until somebody has said what it
 * reads. Nothing else of a rule reads our odds at one contract an order: an exit on
 * a reversal asks the entry's signal again.
 */
export function needsOf({
  entry,
  filters,
}: Pick<Rule, "entry" | "filters">): RuleNeeds {
  const news = filters.skipNews
  switch (entry.kind) {
    case "edge":
      // No day has the odds of a package or of a model. `savedDaysProblem` refuses such a rule, so no judge replays it.
      if (entry.numbers === "package" || entry.numbers === "variables")
        return { numbers: undefined, trust: false, news }
      // Only both odds together are moved by the trust (`combine`).
      return { numbers: entry.numbers, trust: entry.odds === "blended", news }
    case "price_move":
    case "bitcoin_move":
    case "leader":
    case "last_window":
    case "big_orders":
    case "always":
      return { numbers: undefined, trust: false, news }
  }
}

/**
 * The rules that the markets of a series are left out for on one day:
 *  - `every`: all of them.
 *  - `nightly`: those that go by the nightly numbers.
 *  - `skips_news`: those that stay out around scheduled news.
 *  - `fixed_trust`, `nightly_trust`: those that read the trust in the odds of the
 *    fixed or of the nightly numbers.
 */
export type LeftOutFor =
  "every" | "nightly" | "skips_news" | "fixed_trust" | "nightly_trust"

export const isLeftOutFor = (
  leftOut: readonly LeftOutFor[],
  { numbers, trust, news }: RuleNeeds
): boolean =>
  leftOut.includes("every") ||
  (numbers === "nightly" && leftOut.includes("nightly")) ||
  (news && leftOut.includes("skips_news")) ||
  (trust &&
    leftOut.includes(numbers === "nightly" ? "nightly_trust" : "fixed_trust"))

/**
 * The finished markets of one series on one day of the judge: those that closed after
 * the midnight that begins it and by the midnight that ends it.
 */
export interface SeriesDay {
  series: string
  /** How long one market of the series trades. All of them trade for the same time. */
  lengthMs: number
  markets: readonly MarketBars[]
  /** The rules that these markets are left out for on this day. Decided before a replay of the day. */
  leftOut: readonly LeftOutFor[]
  /**
   * How far our own odds were trusted when a market opened at `openTs`, by the numbers
   * behind them. Asked only for a rule that reads it (`RuleNeeds.trust`).
   */
  trustIn: (numbers: Numbers, openTs: number) => Trust
  /**
   * Whether a moment lay in the quiet time around scheduled news, as far as a bot knew
   * at that moment. Asked only for a rule that stays out then (`RuleNeeds.news`).
   */
  isQuiet: (ts: number) => boolean
}

/** How long a bar of a judged market lasts. Part of `JUDGE_FORM`: a rule decides at the end of each. */
const BAR_MS = 60_000

/**
 * Says in one sentence why these markets are no day of their series, or null when they
 * are one. The contracts of a series trade one after the other, each for the same time.
 * A saved day that says anything else is damaged. Judged all the same, it would give
 * rounds that share minutes, or rounds with more orders than `mostOrdersOf` allows, and
 * such a round ends a test for good (`CandidateStopReason`).
 */
export function seriesDayProblem({
  lengthMs,
  markets,
}: Pick<SeriesDay, "lengthMs" | "markets">): string | null {
  let closed = -Infinity
  for (const market of [...markets].sort((a, b) => a.closeTs - b.closeTs)) {
    const { ticker, openTs, closeTs, stepMs, bid, result } = market
    if (closeTs - openTs !== lengthMs)
      return `${ticker} does not trade for ${(lengthMs / BAR_MS).toString()} minutes.`
    if (stepMs !== BAR_MS || bid.length * BAR_MS !== lengthMs)
      return `${ticker} does not have one bar for each minute.`
    if (openTs < closed)
      return `${ticker} opens before the market before it has closed.`
    if (!isEnding(result)) return `Nobody can say what ${ticker} paid.`
    closed = closeTs
  }
  return null
}

/** Throws when a candidate could not be given whole and fair rounds on this day. */
function checkDays(
  plans: readonly CandidatePlan[],
  days: readonly SeriesDay[]
): void {
  const lengthOf = new Map<string, number>()
  for (const day of days) {
    const { series, lengthMs } = day
    if (lengthOf.has(series))
      throw new Error(`The judge was given two days of ${series} at once.`)
    lengthOf.set(series, lengthMs)
    const problem = seriesDayProblem(day)
    if (problem !== null)
      throw new Error(`The day of ${series} is damaged. ${problem}`)
  }
  for (const plan of plans) {
    const at = `the candidate at place ${plan.place.toString()}`
    const missing = plan.series.find((series) => !lengthOf.has(series))
    // Taken for a day without markets, it would make rounds without one of the series.
    if (missing !== undefined)
      throw new Error(
        `The judge was given no day of ${missing}, which ${at} names.`
      )
    // Its rounds would share minutes: a short market closes while a long one is open.
    if (
      new Set(plan.series.map((series) => lengthOf.get(series))).size > 1 &&
      !isLeftOutOn(plan, days)
    )
      throw new Error(
        `The markets of the series that ${at} names do not trade for the same time.`
      )
  }
}

/** Whether a candidate takes no round on this day: one of its series is left out for its rule. */
export const isLeftOutOn = (
  { rule, series }: Pick<CandidatePlan, "rule" | "series">,
  days: readonly Pick<SeriesDay, "series" | "leftOut">[]
): boolean => {
  const needs = needsOf(rule)
  return days.some(
    (day) => series.includes(day.series) && isLeftOutFor(day.leftOut, needs)
  )
}

/**
 * The most orders that a round of a candidate can hold: as many entries as the times of
 * its rule leave room for (`plainRule`), and `Rule.maxEntries` at most, in one market
 * of each of its series. It follows from the entry alone, so it is known before a round
 * opens, and it is the same on a day on which a series has no market.
 *
 * One order weighs its share of them. A rule that could enter without end and does so
 * once says next to nothing, so its candidate never earns its place.
 */
export const mostOrdersOf = ({
  rule,
  series,
}: Pick<CandidatePlan, "rule" | "series">): number =>
  plainRule(rule).maxEntries * series.length

/** Which of these candidates are one idea (`isSameIdea`). */
export const repeatsOf = (plans: readonly CandidatePlan[]): IsRepeat =>
  repeatsAmong(
    plans.map(({ place, rule, series }) => ({
      place,
      signal: rule.entry.kind,
      series,
    }))
  )

/**
 * The candidates after the markets of one day.
 *
 * `judged` holds the candidates in the order of their places. One without a plan takes
 * no round, and so does one that is left out on this day (`isLeftOutOn`). Give the day
 * of every series that a plan names, and give it whole: the closes are taken in the order
 * of time, all series together, and a later call for an earlier close would let a
 * candidate see the rounds of the others that came after it.
 *
 * @param accepted The share of all that is found that may be false: the owner's number.
 * @param isRepeat `repeatsOf` the plans of the whole list. A candidate that takes no round on this day may have earned a place, and then the bars of the others go by it.
 */
export function judgeDay(
  judged: readonly JudgedCandidate[],
  plans: readonly CandidatePlan[],
  days: readonly SeriesDay[],
  accepted: number,
  isRepeat: IsRepeat
): JudgedCandidate[] {
  checkDays(plans, days)
  const planOf = new Map(
    plans
      .filter((plan) => !isLeftOutOn(plan, days))
      .map((plan) => [
        plan.place,
        { ...plan, needs: needsOf(plan.rule), mostOrders: mostOrdersOf(plan) },
      ])
  )
  const closes = new Map<number, { day: SeriesDay; market: MarketBars }[]>()
  for (const day of days)
    for (const market of day.markets) {
      const together = closes.get(market.closeTs)
      if (together) together.push({ day, market })
      else closes.set(market.closeTs, [{ day, market }])
    }

  let next = [...judged]
  for (const closeTs of [...closes.keys()].sort((a, b) => a - b)) {
    const together = closes.get(closeTs) ?? []
    /** What a body traded in a market of this close, by the market's place in `together`. */
    const replayed = new Map<string, readonly BacktestTrade[]>()
    const rounds: CandidateRound[] = []
    for (const one of next) {
      const plan = planOf.get(one.place)
      if (!plan) continue
      const trades: BacktestTrade[] = []
      let hasMarket = false
      for (const [at, { day, market }] of together.entries()) {
        if (market.kind !== plan.rule.market) continue
        if (!plan.series.includes(day.series)) continue
        if (!countsInRound(one, market.openTs)) continue
        hasMarket = true
        const key = `${at.toString()} ${plan.bodyHash}`
        let made = replayed.get(key)
        if (!made) {
          const trust = plan.needs.trust
            ? day.trustIn(plan.needs.numbers, market.openTs)
            : []
          const named = [{ id: plan.bodyHash, rule: plan.rule }]
          made =
            playWindow(
              market,
              named,
              () => trust,
              plan.needs.news ? day.isQuiet : undefined
            ).trades.get(plan.bodyHash) ?? []
          replayed.set(key, made)
        }
        trades.push(...made)
      }
      if (hasMarket)
        rounds.push({
          place: one.place,
          line: plan.line,
          mostOrders: plan.mostOrders,
          trades,
        })
    }
    next = judgeMoment(next, rounds, closeTs, accepted, isRepeat)
  }
  return next
}
