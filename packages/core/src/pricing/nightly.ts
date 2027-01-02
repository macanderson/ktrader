/**
 * The price model's numbers, learned again every night.
 *
 * A coin's fixed numbers (volatility-coins.ts) are one picture of six weeks.
 * Markets change, and a forecast made with old numbers drifts away from the one
 * a rule was tested with. So the numbers can also come as a list of nights: one
 * set for each day, made at its first midnight from what was known by then.
 *
 * Every night learns the rhythm of the day from the four weeks before. Every
 * seventh, on Fridays, the regression is fitted again on the six weeks before.
 * It is a regression of logs, and it finds its way back to sizes by half the
 * variance of what the fit leaves over. This is the fit that the rule was
 * tested with (`research/study/official.py`), and the program that a test holds
 * it to is `research/model/export_nights.py`.
 *
 * A night holds from its midnight (UTC) until the next night's. When the set
 * changes, the forecast starts again from the last two days of minutes, because
 * the moves in its memory were divided by the old rhythm.
 *
 * A price that closes for nights and weekends is learned from its trading minutes alone,
 * put end to end as in the memory of the forecast (`volatility.ts`). A closed minute is
 * no quiet one, and the first minute after a closed night holds the jump over it, so
 * neither counts (`countedMinutes`). Nor does a minute that nobody knows
 * (`MinuteMoves.unknown`). No study has tested this fit on such a price yet.
 *
 * Nothing here reads a clock or a store. A scheduled job keeps the minutes and
 * the nights and hands them over as data, the way the trust is handed over.
 */
import type { MarketBars } from "../backtest"
import type { Learned } from "../learning/trust"
import { leastSquares } from "../math/least-squares"
import { squaredMoves } from "../readings"
import type { Rule } from "../rule"
import { tradingStretches } from "../trading-hours"
import type { TradingHours } from "../trading-hours"
import { placeInRhythm, rhythm } from "./volatility"
import type { MinuteClose } from "./volatility"
import type { CoinModel } from "./volatility-coins"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const MINUTES_A_DAY = 1_440

/** Days before a midnight from which the rhythm of the day is learned. Closed days are among them. */
const RHYTHM_DAYS = 28
/** Days before a refit from which the weights are learned, and the time from one refit to the next. */
const FIT_DAYS = 42
const REFIT_DAYS = 7
/** Every fifth minute is one line of the fit. The ones between would say nearly the same. */
const FIT_STEP = 5
/** A stretch without any move counts as this much a minute. It has no logarithm of its own. */
const STILL = 1e-13
/** The numbers of a night are kept to this many digits. */
const DIGITS = 8

/**
 * Days of minutes that a night rests on, counted back from its midnight: up to six
 * to the last refit, the days of the fit, one more for the averages of its first
 * line, and the days that the rhythm of that one is learned from.
 */
export const DAYS_BEHIND_A_NIGHT = REFIT_DAYS - 1 + FIT_DAYS + 1 + RHYTHM_DAYS

/** The numbers for one day. They take the place of the coin's fixed ones. */
export interface ModelNight extends Pick<
  CoinModel,
  "hours" | "minutes" | "horizons"
> {
  /**
   * Midnight UTC. The numbers hold for every moment after it, until the next
   * night's. They were made only from minutes that had ended by then. The minute
   * that ends at midnight sharp belongs to the day that ends.
   */
  ts: number
}

/**
 * Everything a night job has learned, for rules that go by it (`entry.numbers`).
 * Plain data that can be saved as JSON.
 */
export interface NightlyNumbers {
  /** By coin ("BTC"), oldest first. */
  nights: Readonly<Record<string, readonly ModelNight[]>>
  /**
   * What results have taught about the odds that these nights give, by series. It
   * belongs to these odds and to no others: how far odds can be trusted depends on
   * the numbers they were made with.
   */
  learned: Readonly<Record<string, Learned>>
}

/** How much a coin moved in every minute of a stretch of time. There are no holes. */
export interface MinuteMoves {
  /** When the first of the minutes ended. The next one ended a minute later, and so on. */
  from: number
  /** Each minute's four squared 15-second steps of the log price, added up. */
  moved: readonly number[]
  /** When the minutes ended that no source knows. Nothing is learned from them, whatever `moved` holds. Left out: every minute counts as `moved` has it. */
  unknown?: ReadonlySet<number>
}

/**
 * The moves of every minute that ended from `from` to `until`, both included.
 *
 * `index` are the minutes of the coin's official index. A minute counts as it was
 * measured there (`moved`). Where a reading was missing, the step between the last
 * prices of the two minutes on one exchange stands in: `spot`, oldest first, only
 * minutes in which it traded. A price holds until the next trade, so a minute that
 * nobody knows counts as one without a move. Whoever calls this has to know that
 * both sources were read to the end. Without an exchange such a minute is `unknown`.
 */
export function minuteMoves(
  index: readonly MinuteClose[],
  spot: readonly MinuteClose[],
  from: number,
  until: number
): MinuteMoves {
  const measured = new Map(index.map(({ ts, moved }) => [ts, moved]))
  const moved: number[] = []
  let next = 0
  let price: number | null = null
  const priceAt = (ts: number): number | null => {
    for (let one = spot[next]; one && one.ts <= ts; one = spot[++next])
      price = one.close
    return price
  }
  let before = priceAt(from - MINUTE)
  for (let ts = from; ts <= until; ts += MINUTE) {
    const now = priceAt(ts)
    moved.push(
      measured.get(ts) ??
        (before === null || now === null ? 0 : squaredMoves([before, now]))
    )
    before = now
  }
  return { from, moved }
}

/**
 * The nights from midnight `from` to midnight `until`, both included, oldest first.
 * One is left out when `moves` does not reach back `DAYS_BEHIND_A_NIGHT` days from
 * it, when they end before it, and when the coin did not move enough to learn from.
 * What is later than a night's midnight has no influence on it. `tradingHours` are the
 * coin's.
 */
export function learnNights(
  model: CoinModel,
  minutes: MinuteMoves,
  from: number,
  until: number,
  tradingHours: TradingHours = "always"
): ModelNight[] {
  const moves: Moves = {
    ...minutes,
    counts: countedMinutes(minutes, tradingHours),
  }
  const sizesOf = remember((midnight) => sizesOn(moves, midnight))
  const rhythmOf = remember((midnight) => rhythmBefore(midnight, sizesOf))
  const fitOf = remember((refit) => fitAt(model, moves, refit, rhythmOf))
  const nights: ModelNight[] = []
  for (let ts = Math.ceil(from / DAY) * DAY; ts <= until; ts += DAY) {
    const own = rhythmOf(ts)
    const horizons = fitOf(lastRefit(ts))
    if (!own || !horizons) continue
    nights.push({
      ts,
      hours: own.hours.map(rounded),
      minutes: own.minutes.map(rounded),
      horizons: horizons.map(({ minutes, weights }) => ({
        minutes,
        weights: weights.map(rounded),
      })),
    })
  }
  return nights
}

type Rhythm = Pick<CoinModel, "hours" | "minutes">

/** Asks each question about a midnight only once. */
function remember<T>(ask: (midnight: number) => T): (midnight: number) => T {
  const answers = new Map<number, T>()
  return (midnight) => {
    const known = answers.get(midnight)
    if (known !== undefined) return known
    const answer = ask(midnight)
    answers.set(midnight, answer)
    return answer
  }
}

const rounded = (value: number): number => Number(value.toPrecision(DIGITS))

const add = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + value, 0)

/** The last Friday, 00:00 UTC, by a midnight. The first Friday of 1970 was day 1. */
function lastRefit(midnight: number): number {
  const day = midnight / DAY
  return (day - ((day - 1) % REFIT_DAYS)) * DAY
}

/** Whether the minutes from `began` to `ended` are all there. */
const covers = (
  { from, moved }: MinuteMoves,
  began: number,
  ended: number
): boolean =>
  from - MINUTE <= began && ended <= from + (moved.length - 1) * MINUTE

interface Moves extends MinuteMoves {
  /** 1 for each minute that is learned from. */
  counts: Uint8Array
}

/** Every minute that is known. */
function countedMinutes(
  minutes: MinuteMoves,
  tradingHours: TradingHours
): Uint8Array {
  const counts = tradedMinutes(minutes, tradingHours)
  for (const ts of minutes.unknown ?? [])
    counts[(ts - minutes.from) / MINUTE] = 0
  return counts
}

/** Every minute around the clock. Otherwise the trading minutes, without the first after a closed night: `movesBetween` in volatility.ts leaves the same ones out. */
function tradedMinutes(
  { from, moved }: MinuteMoves,
  tradingHours: TradingHours
): Uint8Array {
  const counts = new Uint8Array(moved.length)
  if (tradingHours === "always") return counts.fill(1)
  const first = from - MINUTE
  // From a minute before, or the first of them would pass for the first of a morning.
  for (const [opens, closes] of tradingStretches(
    tradingHours,
    first - MINUTE,
    first + moved.length * MINUTE
  ))
    for (let began = opens + MINUTE; began < closes; began += MINUTE)
      counts[(began - first) / MINUTE] = 1
  return counts
}

/** Where the minute that began at `began` stands in `moved` and `counts`. */
const placeOf = ({ from }: MinuteMoves, began: number): number =>
  (began + MINUTE - from) / MINUTE

/** Sizes of moves added up by hour and by minute of the hour, and how many minutes are behind each sum. */
interface Sizes {
  hours: number[]
  minutes: number[]
  inHours: number[]
  inMinutes: number[]
}

const noSizes = (hours: number): Sizes => ({
  hours: new Array<number>(hours).fill(0),
  minutes: new Array<number>(60).fill(0),
  inHours: new Array<number>(hours).fill(0),
  inMinutes: new Array<number>(60).fill(0),
})

const addAt = (sums: number[], place: number, value: number): void => {
  sums[place] = (sums[place] ?? 0) + value
}

/** How large the moves of one day were. */
function sizesOn(moves: Moves, midnight: number): Sizes | null {
  if (!covers(moves, midnight, midnight + DAY)) return null
  const sizes = noSizes(24)
  for (let i = 0; i < MINUTES_A_DAY; i++) {
    const place = placeOf(moves, midnight + i * MINUTE)
    if (!moves.counts[place]) continue
    const size = Math.sqrt(moves.moved[place] ?? 0)
    const [hour, minute] = [Math.floor(i / 60), i % 60]
    addAt(sizes.hours, hour, size)
    addAt(sizes.inHours, hour, 1)
    addAt(sizes.minutes, minute, size)
    addAt(sizes.inMinutes, minute, 1)
  }
  return sizes
}

/**
 * The rhythm of the day by the four weeks before a midnight: how large the moves of
 * each hour and of each minute of the hour were against all of them. It is scaled so
 * that taking it out leaves the average variance as it was. An hour that was closed on
 * all of these days, as those of a weekend, counts as a usual one. A price can open in
 * such an hour after the clocks have changed.
 */
function rhythmBefore(
  midnight: number,
  sizesOf: (midnight: number) => Sizes | null
): Rhythm | null {
  const all = noSizes(48)
  for (let day = midnight - RHYTHM_DAYS * DAY; day < midnight; day += DAY) {
    const sizes = sizesOf(day)
    if (!sizes) return null
    // A weekday has none of a weekend's hours.
    const { hour: first } = placeInRhythm(day)
    for (let i = 0; i < 24; i++) {
      addAt(all.hours, first + i, sizes.hours[i] ?? 0)
      addAt(all.inHours, first + i, sizes.inHours[i] ?? 0)
    }
    for (let i = 0; i < 60; i++) {
      addAt(all.minutes, i, sizes.minutes[i] ?? 0)
      addAt(all.inMinutes, i, sizes.inMinutes[i] ?? 0)
    }
  }
  const counted = add(all.inMinutes)
  const usual = add(all.minutes) / counted
  /** Null for one without a minute that counts. */
  const against = (sums: number[], counts: number[]): (number | null)[] =>
    sums.map((sum, i) => (counts[i] ? sum / counts[i] / usual : null))
  const hours = against(all.hours, all.inHours)
  const minutes = against(all.minutes, all.inMinutes)
  // An hour in which nothing ever moves has no rhythm that could be taken out.
  const hasRhythm = [...hours, ...minutes].every(
    (size) => size === null || (size > 0 && size < Infinity)
  )
  if (counted === 0 || !hasRhythm) return null
  /** The average square, each as often as it counts. `each` is what it counts when it is never closed. */
  const squareOf = (
    sizes: (number | null)[],
    counts: number[],
    each: number
  ): number =>
    add(
      sizes.map(
        (size, i) => (size ?? 0) * (size ?? 0) * ((counts[i] ?? 0) / each)
      )
    ) /
    (counted / each)
  // Around the clock every hour has every minute, so the average square is the product of the two averages.
  // An hour that opens halfway makes that a little wrong, by one factor for all: the fit takes it out again.
  const square =
    squareOf(hours, all.inHours, 60) *
    squareOf(minutes, all.inMinutes, counted / 60)
  return {
    hours: hours.map((size) => (size === null ? 1 : size / Math.sqrt(square))),
    minutes: minutes.map((size) => size ?? 1),
  }
}

/**
 * The weights of the regression by the six weeks before a refit. Every line is one
 * moment: how much the coin had moved over each of the lags, and how much it moved
 * over the horizon that followed. No horizon reaches past the refit, or over a closed
 * night, as no contract does, or over a minute that is not known. The lags do reach over
 * both, as in the forecast.
 */
function fitAt(
  model: CoinModel,
  moves: Moves,
  refit: number,
  rhythmOf: (midnight: number) => Rhythm | null
): CoinModel["horizons"] | null {
  /** The moves without their rhythm, added up: `total[i]` holds the first `i` minutes that count. */
  const total = new Float64Array((FIT_DAYS + 1) * MINUTES_A_DAY + 1)
  /** When each of them began. */
  const begins = new Float64Array(total.length)
  let filled = 0
  for (let day = refit - (FIT_DAYS + 1) * DAY; day < refit; day += DAY) {
    const own = rhythmOf(day)
    if (!own || !covers(moves, day, day + DAY)) return null
    for (let began = day; began < day + DAY; began += MINUTE) {
      const place = placeOf(moves, began)
      if (!moves.counts[place]) continue
      const move = (moves.moved[place] ?? 0) / rhythm(own, began)
      total[filled + 1] = (total[filled] ?? 0) + move
      begins[filled] = began
      filled++
    }
  }
  /** The average move of the minutes from the `from`th to the `to`th. */
  const between = (from: number, to: number): number =>
    ((total[to] ?? 0) - (total[from] ?? 0)) / (to - from)
  /** Whether these minutes follow each other without one between them that does not count. */
  const isUnbroken = (from: number, to: number): boolean =>
    (begins[to - 1] ?? 0) - (begins[from] ?? 0) === (to - 1 - from) * MINUTE

  const lines: number[] = []
  const columns = [1, ...model.lags].map((): number[] => [])
  for (let i = MINUTES_A_DAY; i <= filled; i += FIT_STEP) {
    const day = between(i - MINUTES_A_DAY, i)
    if (!(day > 0)) continue
    lines.push(i)
    const recent = model.lags.map((lag) =>
      Math.log(Math.max(between(i - lag, i), model.quietFloor * day))
    )
    for (const [place, value] of [1, ...recent].entries())
      columns[place]?.push(value)
  }

  const fitted: { minutes: number; weights: number[] }[] = []
  for (const { minutes } of model.horizons) {
    const isUsed = lines.map(
      (i) => i + minutes < filled && isUnbroken(i, i + minutes)
    )
    const ahead = lines
      .filter((_, line) => isUsed[line])
      .map((i) => Math.log(Math.max(between(i, i + minutes), STILL)))
    const own = columns.map((column) =>
      column.filter((_, line) => isUsed[line])
    )
    const weights = leastSquares(own, ahead)
    if (!weights) return null
    const left = ahead.map((value, line) =>
      weights.reduce((rest, w, i) => rest - w * (own[i]?.[line] ?? 0), value)
    )
    const [base = 0, ...others] = weights
    fitted.push({ minutes, weights: [base + variance(left) / 2, ...others] })
  }
  return fitted
}

function variance(values: readonly number[]): number {
  const mean = add(values) / values.length
  return add(values.map((value) => (value - mean) ** 2)) / values.length
}

/**
 * The night whose numbers hold at `ts`: the newest one that began before it. Null
 * before the first. `nights` are oldest first.
 */
export function nightAt(
  nights: readonly ModelNight[],
  ts: number
): ModelNight | null {
  let [low, high] = [0, nights.length]
  while (low < high) {
    const middle = (low + high) >> 1
    if ((nights[middle]?.ts ?? Infinity) < ts) low = middle + 1
    else high = middle
  }
  return nights[low - 1] ?? null
}

/** A coin's numbers with those of a night in place of the fixed ones. */
export const modelOn = (
  model: CoinModel,
  { hours, minutes, horizons }: ModelNight
): CoinModel => ({ ...model, hours, minutes, horizons })

/** Where the numbers behind the odds come from. Undefined for the coin's fixed ones. */
export type Numbers = "nightly" | undefined

/**
 * The same for a rule, whose odds can also come from a package of contract types or from a
 * model over variables. The engine makes and learns neither: the bot asks the package
 * (`package-odds.ts` in `apps/bot/src`), `score` in `models/score.ts` works out a model, and
 * no saved day has either.
 */
export type RuleNumbers = Numbers | "package" | "variables"

/** What a rule asks for. A rule that reads no odds of ours asks for nothing. */
export const numbersOf = ({ entry }: Pick<Rule, "entry">): RuleNumbers =>
  entry.kind === "edge" ? entry.numbers : undefined

/**
 * What a rule with these numbers sees of a live contract. Without a night the engine
 * lets the fixed numbers stand in (`nightTs` is null then). A rule that goes by the
 * nightly ones was never tested on them, so here it has no odds: it buys nothing and
 * takes back the bids that wait. What it holds it still sells at its prices.
 *
 * The engine has no odds of a package or of a model over variables either, so a rule that
 * goes by one sees none here. Whoever has those odds puts them in place.
 */
export const onNight = <
  View extends {
    nightTs?: number | null
    model: number | null
    blended: number | null
  },
>(
  numbers: RuleNumbers,
  seen: View
): View =>
  numbers === "package" ||
  numbers === "variables" ||
  (numbers === "nightly" && seen.nightTs == null)
    ? { ...seen, model: null, blended: null }
    : seen

/**
 * A past market with the odds from the numbers of each night in place of the usual
 * ones. Null when they are not at hand. One that has them in place already is given
 * back as it is.
 */
export function onNightly(market: MarketBars): MarketBars | null {
  if (market.numbers === "nightly") return market
  const { nightly, modelVersion: _, ...bars } = market
  return nightly ? { ...bars, ...nightly, numbers: "nightly" } : null
}

/** Whether a past market has the odds of the nightly numbers. A day gets them after it was saved. */
export const hasNightlyOdds = ({
  nightly,
  numbers,
}: Pick<MarketBars, "nightly" | "numbers">): boolean =>
  nightly !== undefined || numbers === "nightly"

/**
 * Past markets with the odds from these numbers in place. Every test of a rule starts
 * here, with `numbersOf` the rule. It does no harm to call this twice.
 *
 * A market whose odds from these numbers are not at hand has none. Odds from other
 * numbers would make it a test of another strategy. So too with a model over variables, where
 * `modelVersion` says which one the rule names: `withModelOdds` (models/bars.ts) puts them in place.
 */
export const marketsWith = (
  numbers: RuleNumbers,
  markets: readonly MarketBars[],
  modelVersion?: string
): MarketBars[] =>
  markets.map((market) => {
    if (
      market.numbers === numbers &&
      (numbers !== "variables" || market.modelVersion === modelVersion)
    )
      return market
    const known = numbers === "nightly" ? onNightly(market) : null
    if (known) return known
    const { numbers: _, nightly: __, modelVersion: ___, ...bars } = market
    return {
      ...bars,
      odds: new Uint16Array(bars.odds.length),
      expectedMove: null,
      lastWindowSd: null,
      ...(numbers === "nightly" && { numbers }),
    }
  })
