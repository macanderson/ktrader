/**
 * What the scanner tells about itself, and the numbers that the Lab and an agent are shown:
 * `gapScanReport` puts the days together. It never adds a sure relation to one that is not.
 */
import type { Micros, Qty } from "../units"
import { type Relation, RELATIONS } from "./line"
import { CERTAINTIES, type Certainty } from "./payout"
import {
  type Gap,
  type GapTotals,
  gapKey,
  IGNORED,
  type Ignored,
  type Pace,
  PACES,
  PURSES,
  type PurseSize,
  type ScanDay,
  SPANS_MS,
  type Try,
  tryKey,
  type TryTotals,
} from "./record"

/** Whether the scanner is wanted. Without one it is off. */
export interface ScanSwitch {
  isOn: boolean
  changedTs: number
  changedBy: string
}

/** What is not watched, in contracts, by the reason. */
export interface LeftOutBooks {
  /** More than the scanner is set to follow. The least traded are left out first. */
  overLimit: number
  /** Without a strike that could be read, or alone on their number. */
  noRelation: number
  /** Bitcoin's windows of 15 minutes or less, unread until the January test. */
  sealed: number
  /** Fees that cannot be worked out. */
  fees: number
}

export const leftOutOf = (books: LeftOutBooks): number =>
  books.overLimit + books.noRelation + books.sealed + books.fees

/** Written down twice a minute while the process runs. */
export interface ScanStatus {
  /** One start of the process. */
  run: string
  startedTs: number
  ts: number
  state: "off" | "starting" | "watching" | "trouble"
  /** What is wrong, as one sentence. */
  problem: string | null
  books: { wanted: number; known: number }
  leftOut: LeftOutBooks
  lines: Record<Certainty, number>
  series: number
  /** When the list of open contracts was last read to its end. */
  listedTs: number | null
  load: {
    messagesASecond: number
    /** The share of one processor. */
    cpu: number
    memoryMb: number
    /** How late Kalshi's messages get here. Null while nobody knows. */
    delayMs: number | null
  }
  /** Those that are open now, the most profitable first. At most `OPEN_SHOWN`. */
  open: Gap[]
}

export const OPEN_SHOWN = 30
/** The status is this old at most while the process runs. */
export const STATUS_EVERY_MS = 30_000
const LATE_AFTER_MS = 5 * 60_000

export type ScanHealth =
  | { state: "off" | "running"; why: null }
  | { state: "late" | "trouble"; why: string }

/** Whether the scanner does what its switch says. */
export function scanHealth(
  wanted: ScanSwitch | null,
  status: ScanStatus | null,
  now: number
): ScanHealth {
  if (wanted?.isOn !== true) return { state: "off", why: null }
  const since = Math.max(wanted.changedTs, status?.ts ?? 0)
  if (status === null || now - status.ts > LATE_AFTER_MS)
    return now - since > LATE_AFTER_MS
      ? {
          state: "late",
          why: "It is switched on and has not been heard of for more than five minutes.",
        }
      : { state: "running", why: null }
  if (status.state === "trouble")
    return {
      state: "trouble",
      why: status.problem ?? "It says that something is wrong.",
    }
  return { state: "running", why: null }
}

/** What a try made: its whole groups, less what its lone legs lost when they were sold at once. */
export const tryResult = ({
  setsProfit,
  loneIfSold,
}: Pick<Try, "setsProfit" | "loneIfSold">): Micros => setsProfit + loneIfSold

export interface GapRow {
  relation: Relation
  certainty: Certainty
  gaps: number
  /** Half of those that closed were open no longer than this. Null when none has closed. */
  middleMs: number | null
  /** True when the middle one was open for longer than the last span, which `middleMs` then gives. */
  isLonger: boolean
  /** Contracts of each leg that could be bought at a profit, on average. */
  contracts: Qty
  /** What all of them could have made if every leg had been filled. */
  profit: Micros
  overADollar: number
  unconfirmedByKalshi: number
}

export interface TryRow {
  certainty: Certainty
  pace: Pace
  purse: PurseSize
  tries: number
  full: number
  part: number
  lone: number
  none: number
  setsProfit: Micros
  /** Zero or less: what the lone legs lost when they were sold at once. */
  loneIfSold: Micros
  /** `setsProfit` and `loneIfSold` for each day that was watched, in millionths of a dollar. Null before the first hour. */
  aDay: Micros | null
  settled: number
  setsPaid: Micros
  loneIfHeld: Micros
}

export interface ScanReport {
  days: number
  watchedMs: number
  gaps: GapRow[]
  tries: TryRow[]
  ignored: Record<Ignored, number>
}

const sumOf = <T extends Record<string, unknown>>(
  all: readonly T[],
  key: keyof T
): number => all.reduce((sum, one) => sum + Number(one[key]), 0)

/** The span that the middle one falls in, by its upper end. */
function middleOf(
  spans: readonly number[]
): Pick<GapRow, "middleMs" | "isLonger"> {
  const all = spans.reduce((sum, count) => sum + count, 0)
  if (all === 0) return { middleMs: null, isLonger: false }
  let seen = 0
  const at = spans.findIndex((count) => (seen += count) * 2 >= all)
  const span = SPANS_MS[at]
  return span === undefined
    ? { middleMs: SPANS_MS.at(-1) ?? null, isLonger: true }
    : { middleMs: span, isLonger: false }
}

const HOUR = 3_600_000
const DAY = 24 * HOUR

export function gapScanReport(days: readonly ScanDay[]): ScanReport {
  const watchedMs = sumOf(
    days.map(({ watchedMs }) => ({ watchedMs })),
    "watchedMs"
  )
  const gaps = CERTAINTIES.flatMap((certainty) =>
    RELATIONS.flatMap((relation): GapRow[] => {
      const all = days
        .map((day) => day.gaps[gapKey(relation, certainty)])
        .filter((one): one is GapTotals => one !== undefined)
        .map((one) => ({ ...one }))
      const count = sumOf(all, "gaps")
      if (count === 0) return []
      const spans = Array.from({ length: SPANS_MS.length + 1 }, (_, at) =>
        all.reduce((sum, one) => sum + (one.spans[at] ?? 0), 0)
      )
      return [
        {
          relation,
          certainty,
          gaps: count,
          ...middleOf(spans),
          contracts: Math.round(sumOf(all, "qty") / count),
          profit: sumOf(all, "profit"),
          overADollar: sumOf(all, "overADollar"),
          unconfirmedByKalshi: sumOf(all, "unconfirmedByKalshi"),
        },
      ]
    })
  )
  const tries = CERTAINTIES.flatMap((certainty) =>
    PACES.flatMap((pace) =>
      PURSES.flatMap((purse): TryRow[] => {
        const all = days
          .map((day) => day.tries[tryKey(certainty, pace, purse)])
          .filter((one): one is TryTotals => one !== undefined)
          .map((one) => ({ ...one }))
        if (all.length === 0) return []
        const setsProfit = sumOf(all, "setsProfit")
        const loneIfSold = sumOf(all, "loneIfSold")
        const end = (of: keyof TryTotals["ends"]): number =>
          all.reduce((sum, { ends }) => sum + ends[of], 0)
        return [
          {
            certainty,
            pace,
            purse,
            tries: sumOf(all, "tries"),
            full: end("full"),
            part: end("part"),
            lone: end("lone"),
            none: end("none"),
            setsProfit,
            loneIfSold,
            aDay:
              watchedMs < HOUR
                ? null
                : Math.round(
                    (tryResult({ setsProfit, loneIfSold }) * DAY) / watchedMs
                  ),
            settled: sumOf(all, "settled"),
            setsPaid: sumOf(all, "setsPaid"),
            loneIfHeld: sumOf(all, "loneIfHeld"),
          },
        ]
      })
    )
  )
  return {
    days: days.length,
    watchedMs,
    gaps,
    tries,
    ignored: Object.fromEntries(
      IGNORED.map((what) => [
        what,
        days.reduce((sum, day) => sum + day.ignored[what], 0),
      ])
    ) as Record<Ignored, number>,
  }
}
