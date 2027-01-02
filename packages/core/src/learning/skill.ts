/**
 * Where ktrader's odds are better than Kalshi's price, and where they are worse: 21 slices that were fixed before
 * anybody looked, each on the same contracts at the same moments for both.
 *
 * 1. `SLICES`: what they are
 * 2. `skillDay`: one whole UTC day, as sums that can be stored
 * 3. `skillBoard`: many days together, with the margin of each slice and the bar for 21 tries
 *
 * One event counts as one result, however many rows are about it, and one day as one observation (`margins.ts`).
 */
import { MODELLED_COINS } from "../pricing/volatility-coins"
import { MIN_LOSSES, neededT } from "../sim/stats"
import { errorsForTries } from "../tries"
import { averageByDay, errorsFor95, worthOf } from "./margins"
import { logLoss } from "./odds"

/** What was known of a contract at one moment, with its result. */
export interface SkillRow {
  /** All rows of one event are settled by one number. */
  event: string
  /** "BTC". */
  coin: string | null
  closeTs: number
  ts: number
  /** Odds of YES: ours, and what Kalshi's price implied at the same moment. */
  ours: number
  kalshi: number
  /** How far the coin moved then, as a multiple of its ordinary day. Null when nobody knows. */
  liveliness: number | null
  won: 0 | 1
}

/* 1. The slices */

export type SliceGroup = "price" | "time" | "coin" | "market"

interface Slice {
  id: string
  group: SliceGroup
  label: string
  holds: (row: SkillRow) => boolean
}

const MINUTE = 60_000
/** What the likelier side costs. It is the same question for an up and a down contract. */
const favourite = ({ kalshi }: SkillRow): number => Math.max(kalshi, 1 - kalshi)
const left = ({ closeTs, ts }: SkillRow): number => (closeTs - ts) / MINUTE

const price = (from: number, to: number, label: string): Slice => ({
  ...{ id: `price_${from}_${to}`, group: "price", label },
  // In hundredths of a percent, because 0.9 is no exact number.
  holds: (row) => {
    const cents = Math.round(favourite(row) * 10_000) / 100
    return cents >= from && (cents < to || to === 100)
  },
})
const time = (from: number, to: number, label: string): Slice => ({
  ...{ id: `time_${from}_${to}`, group: "time", label },
  holds: (row) => left(row) > from && left(row) <= to,
})
/** Two thirds and one and a half of an ordinary day: as far from it on both sides, as a multiple. */
const CALM = 2 / 3
const WILD = 3 / 2
const market = (
  id: string,
  label: string,
  holds: (liveliness: number) => boolean
): Slice => ({
  ...{ id: `market_${id}`, group: "market", label },
  holds: ({ liveliness }) => liveliness !== null && holds(liveliness),
})

/**
 * Fixed on 2 January 2027. Another slice, or another edge of one, is a new look at the same days: then all of them get a
 * new bar. One slice at a time, and never two crossed.
 */
export const SLICES: readonly Slice[] = [
  price(50, 60, "50¢ to 60¢"),
  price(60, 75, "60¢ to 75¢"),
  price(75, 90, "75¢ to 90¢"),
  price(90, 97, "90¢ to 97¢"),
  price(97, 99, "97¢ to 99¢"),
  price(99, 100, "99¢ and more"),
  time(15, Infinity, "More than 15 minutes"),
  time(5, 15, "5 to 15 minutes"),
  time(2, 5, "2 to 5 minutes"),
  time(1, 2, "1 to 2 minutes"),
  time(0, 1, "The last minute"),
  ...MODELLED_COINS.map((coin): Slice => ({
    ...{ id: `coin_${coin}`, group: "coin", label: coin },
    holds: (row) => row.coin === coin,
  })),
  market("calm", "Calm", (moves) => moves < CALM),
  market("ordinary", "Ordinary", (moves) => moves >= CALM && moves <= WILD),
  market("wild", "Wild", (moves) => moves > WILD),
]

/** Everything together. It is no slice, and it is not one of the tries. */
export const EVERYTHING = "all"

/* 2. A day */

/** Odds from here to the next one go into one group to say how often they came true. Finer where most prices are. */
export const SKILL_BINS = [0, 0.01, 0.03, 0.1, 0.25, 0.5, 0.75, 0.9, 0.97, 0.99]

/** Sums of one source of odds. Each event counts 1, shared out over its rows. */
export interface SourceSums {
  logLoss: number
  brier: number
  /** For each of `SKILL_BINS`: the weight, the odds and the wins in it. */
  bins: [weight: number, odds: number, wins: number][]
}

/** One slice of one day. */
export interface SliceSums {
  events: number
  rows: number
  ours: SourceSums
  kalshi: SourceSums
}

/** One whole UTC day by slice. A slice without a row is left out. */
export type SkillDaySums = Record<string, SliceSums>

const noSums = (): SourceSums => ({
  ...{ logLoss: 0, brier: 0 },
  bins: SKILL_BINS.map(() => [0, 0, 0]),
})

function count(
  sums: SourceSums,
  odds: number,
  won: 0 | 1,
  weight: number
): void {
  sums.logLoss += weight * logLoss(odds, won)
  sums.brier += weight * (odds - won) ** 2
  const bin = sums.bins[SKILL_BINS.findLastIndex((from) => odds >= from)]
  if (!bin) return
  bin[0] += weight
  bin[1] += weight * odds
  bin[2] += weight * won
}

function sumsOf(rows: readonly SkillRow[]): SliceSums {
  const perEvent = new Map<string, number>()
  for (const { event } of rows)
    perEvent.set(event, (perEvent.get(event) ?? 0) + 1)
  const sums: SliceSums = {
    ...{ events: perEvent.size, rows: rows.length },
    ...{ ours: noSums(), kalshi: noSums() },
  }
  for (const { event, ours, kalshi, won } of rows) {
    const weight = 1 / (perEvent.get(event) ?? 1)
    count(sums.ours, ours, won, weight)
    count(sums.kalshi, kalshi, won, weight)
  }
  return sums
}

/** The UTC day a contract belongs to. One that closes at midnight belongs to the day before. */
export const skillDayOf = (closeTs: number): string =>
  new Date(closeTs - 1).toISOString().slice(0, 10)

/** Every row of every contract that closed on one UTC day. Rows from after the close say nothing and are left out. */
export function skillDay(rows: readonly SkillRow[]): SkillDaySums {
  const made = rows.filter(({ ts, closeTs }) => ts < closeTs)
  const all: [string, SkillRow[]][] = [
    [EVERYTHING, made],
    ...SLICES.map(({ id, holds }): [string, SkillRow[]] => [
      id,
      made.filter(holds),
    ]),
  ]
  return Object.fromEntries(
    all.flatMap(([id, held]) => (held.length > 0 ? [[id, sumsOf(held)]] : []))
  )
}

/* 3. The board */

/** How good the odds of one source were. Lower is better for all but `sharpness`. */
export interface SourceScore {
  logLoss: number
  brier: number
  /** The part of the Brier score from odds that did not come true as often as they said. */
  calibration: number
  /** What the odds took off it by telling the likely from the unlikely. Higher is better. */
  sharpness: number
}

export interface SkillLine {
  /** One of `SLICES`, or `EVERYTHING`. */
  id: string
  group: SliceGroup | "all"
  label: string
  /** Whole UTC days, events and rows behind it. */
  days: number
  events: number
  rows: number
  /** Null without a row. */
  ours: SourceScore | null
  kalshi: SourceScore | null
  /** Kalshi's log loss less ours: above 0 our odds were the better ones. Null without a row. */
  skill: number | null
  /** How far `skill` can be off with 95% certainty. Null with fewer than two days, counted by what they are worth (`worthOf`). */
  margin: number | null
  /**
   * How far from 0 it has to be, because 21 slices are looked at, times the `rivals` of `skillBoard`. Null for `EVERYTHING`
   * while that is one look, and where nobody can say yet: `saysEnough`.
   */
  bar: number | null
  /** `skill`, moved toward that of all slices as far as luck explains how they differ. Null without a row. */
  pulled: number | null
  verdict: "better" | "worse" | "unclear" | "no_results"
}

const scoreOf = (sums: readonly SourceSums[]): SourceScore => {
  const [logLoss, brier] = [
    sums.reduce((sum, one) => sum + one.logLoss, 0),
    sums.reduce((sum, one) => sum + one.brier, 0),
  ]
  const bins = SKILL_BINS.map((_, at) =>
    sums.reduce(
      (total, one) => {
        const [weight, odds, wins] = one.bins[at] ?? [0, 0, 0]
        return {
          weight: total.weight + weight,
          odds: total.odds + odds,
          wins: total.wins + wins,
        }
      },
      { weight: 0, odds: 0, wins: 0 }
    )
  ).filter(({ weight }) => weight > 0)
  const total = bins.reduce((sum, { weight }) => sum + weight, 0)
  const usual = bins.reduce((sum, { wins }) => sum + wins, 0) / total
  const spread = (of: (bin: (typeof bins)[number]) => number): number =>
    bins.reduce((sum, bin) => sum + bin.weight * of(bin) ** 2, 0) / total
  return {
    ...{ logLoss: logLoss / total, brier: brier / total },
    calibration: spread(({ weight, odds, wins }) => (odds - wins) / weight),
    sharpness: spread(({ weight, wins }) => wins / weight - usual),
  }
}

/** With fewer days than this their spread can be small by luck, and no bar makes up for that: below it `neededT` rises no further. */
export const FEWEST_DAYS = 4

/** Events that ended against the side that Kalshi's price called the likelier one. */
const upsetsIn = ({ bins }: SourceSums): number =>
  bins.reduce(
    (sum, [weight, , wins], at) =>
      sum + ((SKILL_BINS[at] ?? 0) < 0.5 ? wins : weight - wins),
    0
  )

/**
 * Whether a slice has enough behind it for a verdict. Without upsets it has not: bolder odds then look better every day by
 * about the same, so the days hardly differ, and nobody has seen yet what one upset costs.
 */
const saysEnough = (worth: number, kalshi: readonly SourceSums[]): boolean =>
  worth >= FEWEST_DAYS &&
  kalshi.reduce((sum, one) => sum + upsetsIn(one), 0) >= MIN_LOSSES

interface Measured {
  line: SkillLine
  error: number
}

function measure(
  { id, group, label }: Pick<SkillLine, "id" | "group" | "label">,
  days: readonly { day: string; sums: SkillDaySums }[],
  rivals: number
): Measured {
  const found = days.flatMap(({ day, sums }) => {
    const one = sums[id]
    return one ? [{ day, ...one }] : []
  })
  const about = {
    ...{ id, group, label, days: found.length },
    events: found.reduce((sum, { events }) => sum + events, 0),
    rows: found.reduce((sum, { rows }) => sum + rows, 0),
  }
  if (found.length === 0)
    return {
      error: Infinity,
      line: {
        ...{ ...about, ours: null, kalshi: null, skill: null, margin: null },
        ...{ bar: null, pulled: null, verdict: "no_results" },
      },
    }
  // The rows of an event weigh 1 together, so a day weighs as many as it has events.
  const { average, error } = averageByDay(
    found.map(({ day, events, ours, kalshi }) => ({
      ...{ day, weight: events },
      value: (kalshi.logLoss - ours.logLoss) / events,
    }))
  )
  // A day with hundreds of events beside days with a few is worth hardly more than that one day.
  const worth = worthOf(found.map(({ events }) => events))
  const margin = worth < 2 ? null : errorsFor95(worth) * error
  // The higher of both, as in `triesBar`. With few days that is `neededT`.
  const looks = id === EVERYTHING ? rivals : SLICES.length * rivals
  const ofTries = Math.max(errorsForTries(looks), neededT(looks, worth)) * error
  const isEnough = saysEnough(
    worth,
    found.map(({ kalshi }) => kalshi)
  )
  const bar = isEnough && looks > 1 ? ofTries : null
  const needed = isEnough ? (bar ?? margin) : null
  return {
    error: worth < 2 ? Infinity : error,
    line: {
      ...about,
      ours: scoreOf(found.map(({ ours }) => ours)),
      kalshi: scoreOf(found.map(({ kalshi }) => kalshi)),
      ...{ skill: average, margin, bar, pulled: average },
      verdict:
        needed === null || Math.abs(average) <= needed
          ? "unclear"
          : average > 0
            ? "better"
            : "worse",
    },
  }
}

/**
 * Moves each slice toward the whole. What slices differ by has two parts, luck and what is real. The first is known
 * from their errors, so the second is what is left (DerSimonian and Laird). A slice with a large error goes nearly all
 * the way, and one with fewer than two days goes all of it.
 */
function pull(slices: readonly Measured[], whole: number): SkillLine[] {
  const sure = slices.flatMap(({ line: { skill }, error }) =>
    skill !== null && Number.isFinite(error) ? [{ skill, error }] : []
  )
  const real =
    sure.length === 0
      ? 0
      : Math.max(
          0,
          sure.reduce(
            (sum, { skill, error }) => sum + (skill - whole) ** 2 - error ** 2,
            0
          ) / sure.length
        )
  return slices.map(({ line, error }) => {
    if (line.skill === null) return line
    const own = real === 0 ? 0 : real / (real + error ** 2)
    return { ...line, pulled: whole + own * (line.skill - whole) }
  })
}

/**
 * Everything first, and then the slices in their order, also those without a result. Each day once.
 *
 * @param rivals How many sources of odds are put beside the price on these days, this one included. Each gets a board of its
 * own, and the best of them is what gets looked at, so each look counts as that many tries.
 */
export function skillBoard(
  days: readonly { day: string; sums: SkillDaySums }[],
  rivals = 1
): SkillLine[] {
  const whole = measure(
    { id: EVERYTHING, group: "all", label: "Everything" },
    days,
    rivals
  )
  const slices = SLICES.map(({ id, group, label }) =>
    measure({ id, group, label }, days, rivals)
  )
  return [whole.line, ...pull(slices, whole.line.skill ?? 0)]
}
