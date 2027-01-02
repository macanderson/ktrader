/** Stand-in data of the gap scanner, for `?practice`. Every contract, gap and try here is made up. */
import {
  countClosed,
  countOpened,
  countPaid,
  countTry,
  emptyDay,
  type Gap,
  PACES,
  PURSES,
  type ScanDay,
  type Try,
} from "@ktrader/core/gap-scan/record"
import { gapScanReport, type ScanStatus } from "@ktrader/core/gap-scan/report"
import { CENT, CONTRACT, DOLLAR, qtyFromContracts } from "@ktrader/core/units"

import type { GapScanAnswer } from "@/server/capabilities/gap-scan"

export const PRACTICE_NOW = Date.UTC(2027, 0, 5, 15, 30)
const MINUTE = 60_000
const HOUR = 60 * MINUTE

const gap = (
  id: string,
  part: Pick<Gap, "relation" | "certainty" | "openedTs"> & {
    openMs: number | null
    contracts: number
    cents: readonly [number, number]
  }
): Gap => {
  const { openMs, contracts, cents, ...rest } = part
  const qty = qtyFromContracts(contracts)
  const cost = cents.reduce((sum, one) => sum + one * CENT * qty, 0)
  const fees = contracts * 10_000
  const profit = contracts * DOLLAR - cost - fees
  return {
    id,
    line: `sample/${id}`,
    family: "sample",
    version: 1,
    why:
      rest.certainty === "sure"
        ? null
        : "Nobody has read what happens when the number is missing.",
    floor: 1,
    legs: cents.map((one, at) => ({
      ticker: `SAMPLE-${id.toUpperCase()}-${at === 0 ? "LOW" : "HIGH"}`,
      side: at === 0 ? "yes" : "no",
      price: one * CENT,
      offered: qty * (at + 1),
      ageMs: 120 * (at + 1),
    })),
    qty,
    cost,
    fees,
    profit,
    bestProfit: profit,
    closedTs: openMs === null ? null : rest.openedTs + openMs,
    ending:
      openMs === null
        ? null
        : { why: "offer_gone", ticker: `SAMPLE-${id.toUpperCase()}-LOW` },
    payTs: rest.openedTs + 6 * HOUR,
    isConfirmed: openMs === null ? null : true,
    ...rest,
  }
}

const YESTERDAY = PRACTICE_NOW - 24 * HOUR
const GAPS: readonly Gap[] = [
  gap("first", {
    ...{ relation: "order", certainty: "sure", openedTs: YESTERDAY },
    ...{ openMs: 1_800, contracts: 12, cents: [41, 55] },
  }),
  gap("second", {
    ...{ relation: "same_level", certainty: "nearly_sure" },
    ...{ openedTs: YESTERDAY + HOUR, openMs: 42_000 },
    ...{ contracts: 30, cents: [62, 34] },
  }),
  gap("third", {
    ...{ relation: "order", certainty: "sure" },
    ...{ openedTs: PRACTICE_NOW - 2 * HOUR, openMs: 220 },
    ...{ contracts: 4, cents: [18, 79] },
  }),
  gap("fourth", {
    ...{ relation: "range", certainty: "unconfirmed" },
    ...{ openedTs: PRACTICE_NOW - HOUR, openMs: 6_500 },
    ...{ contracts: 80, cents: [47, 49] },
  }),
  gap("fifth", {
    ...{ relation: "order", certainty: "sure" },
    ...{ openedTs: PRACTICE_NOW - 40_000, openMs: null },
    ...{ contracts: 7, cents: [30, 66] },
  }),
]

/** The slow orders come too late for the first leg of a short gap, and then hold one without the other. */
const triesOf = (one: Gap): Try[] =>
  one.certainty === "unconfirmed"
    ? []
    : PACES.flatMap((pace) =>
        PURSES.map((purse): Try => {
          const isShort =
            one.closedTs !== null && one.closedTs - one.openedTs < 1_000
          const isLone = pace === "slow" && isShort
          const loss = isLone ? -(one.qty / CONTRACT) * 30_000 : 0
          const isKnown = one.closedTs !== null && !isShort
          return {
            id: `${one.id}/${pace}/${purse}`,
            gap: one.id,
            relation: one.relation,
            certainty: one.certainty,
            pace,
            purse,
            seenTs: one.openedTs,
            doneTs: one.openedTs + (pace === "bot" ? 150 : 1_250),
            wanted: one.qty,
            sets: isLone ? 0 : one.qty,
            floor: one.floor,
            end: isLone ? "lone" : "full",
            legs: [],
            setsProfit: isLone ? 0 : one.profit,
            loneIfSold: loss,
            loneIfHeld: isKnown ? 0 : null,
            setsPaid: isKnown ? one.profit : null,
            payTs: one.payTs,
          }
        })
      )

const TRIES = GAPS.flatMap(triesOf)

function dayFrom(startTs: number, watchedMs: number): ScanDay {
  const day = new Date(startTs).toISOString().slice(0, 10)
  const all: ScanDay = {
    ...emptyDay(day),
    watchedMs,
    ignored: { stale: 38, crossed: 2, book_wrong: 1, paused: 5 },
  }
  const isOfDay = (ts: number) =>
    new Date(ts).toISOString().slice(0, 10) === day
  for (const one of GAPS.filter(({ openedTs }) => isOfDay(openedTs))) {
    countOpened(all, one)
    countClosed(all, one)
  }
  for (const one of TRIES.filter(({ seenTs }) => isOfDay(seenTs))) {
    countTry(all, one)
    if (one.loneIfHeld !== null) countPaid(all, one)
  }
  return all
}

const STATUS: ScanStatus = {
  run: "sample",
  startedTs: YESTERDAY - HOUR,
  ts: PRACTICE_NOW - 12_000,
  state: "watching",
  problem: null,
  books: { wanted: 4_200, known: 4_187 },
  leftOut: { overLimit: 0, noRelation: 9_300, sealed: 2, fees: 14 },
  lines: { sure: 120, nearly_sure: 310, unconfirmed: 90 },
  series: 64,
  listedTs: PRACTICE_NOW - 4 * MINUTE,
  load: { messagesASecond: 850, cpu: 0.21, memoryMb: 380, delayMs: 34 },
  open: GAPS.filter(({ closedTs }) => closedTs === null),
}

export function practiceGaps(): GapScanAnswer {
  const days = [
    dayFrom(YESTERDAY, 16 * HOUR),
    dayFrom(PRACTICE_NOW, 15.5 * HOUR),
  ]
  return {
    wanted: { isOn: true, changedTs: YESTERDAY - HOUR, changedBy: "sample" },
    health: { state: "running", why: null },
    status: STATUS,
    today: gapScanReport(days.slice(1)),
    all: gapScanReport(days),
    log: {
      gaps: GAPS.filter(({ closedTs }) => closedTs !== null).reverse(),
      tries: TRIES.toReversed(),
    },
  }
}
