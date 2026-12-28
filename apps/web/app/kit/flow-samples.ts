/**
 * Made-up history for the Flow page in the gallery. None of it is real market
 * data, and only the gallery may import this file.
 */
import type { Desk, ParentOrder, SizeTier } from "@ktrader/core"
import { createRandom } from "@ktrader/core/testing/random"
import { formatMarket } from "@ktrader/kalshi/tickers"

import type { FlowHistoryData } from "@/app/flow/history"
import { SAMPLE_NOW, sampleDesk } from "@/app/kit/samples"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const dollars = (value: number) => Math.round(value * 1_000_000)

/** As on the real page at the sample's clock: the weeks that are set aside. */
const SEALED = {
  until: Date.UTC(2027, 0, 17),
  windowsFrom: Date.UTC(2026, 11, 6),
  hoursFrom: Date.UTC(2026, 11, 17),
}

/** Midnight in New York on 10 November 2026: 30 trading days up to the sample's day. */
const FROM = Date.UTC(2026, 10, 10, 5)

/** Orders a day, dollars a day on each side, and how well the class did. */
const CLASSES: [SizeTier, number, number, number][] = [
  ["mega", 7, 43_000, 0.014],
  ["whale", 104, 62_000, -0.011],
  ["mid", 1_390, 51_000, -0.031],
  ["retail", 8_900, 30_000, -0.064],
]

const next = createRandom(29).uniform

/** Newest first. Since the 5th of December only the hourly contracts count, so the days are thinner. */
const days: FlowHistoryData["days"] = Array.from({ length: 30 }, (_, back) => {
  const noon = SAMPLE_NOW - back * DAY
  const day = new Date(noon - 5 * HOUR).toISOString().slice(0, 10)
  const share = noon > SEALED.windowsFrom ? 0.35 : 1
  return CLASSES.map(([tier, orders, spent, luck], size) => {
    const yes = dollars(spent * share * (0.7 + next() * 0.6))
    const no = dollars(spent * share * (0.7 + next() * 0.6))
    return {
      day,
      tier,
      markets: Math.round(share * (96 - size)),
      orders: Math.max(1, Math.round(orders * share * (0.8 + next() * 0.4))),
      yes,
      no,
      profit: Math.round((yes + no) * (luck + (next() - 0.5) * 0.08)),
      after60s: Math.round((luck * 4_000 + (next() - 0.5) * 120) * 10) / 10,
    }
  })
}).flat()

/** The same rows added up, so that the totals and the days agree. */
const totals: FlowHistoryData["totals"] = CLASSES.map(([tier]) => {
  const rows = days.filter((day) => day.tier === tier)
  const sum = (pick: (row: (typeof rows)[number]) => number) =>
    rows.reduce((total, row) => total + pick(row), 0)
  const spent = sum(({ yes, no }) => yes + no)
  return {
    tier,
    markets: sum(({ markets }) => markets),
    orders: sum(({ orders }) => orders),
    yes: sum(({ yes }) => yes),
    no: sum(({ no }) => no),
    profit: sum(({ profit }) => profit),
    after60s:
      Math.round(
        (sum(({ yes, no, after60s }) => (yes + no) * (after60s ?? 0)) / spent) *
          10
      ) / 10,
  }
})

/** Newest first: hourly levels of the last days, and 15-minute windows from before the 6th. */
const whales: ParentOrder[] = Array.from({ length: 30 }, (_, i) => {
  const isHourly = i < 12
  const closeTs = isHourly
    ? Date.UTC(2026, 11, 9, 19) - i * 7 * HOUR
    : SEALED.windowsFrom - (i - 12) * 135 * MINUTE
  const msToClose = Math.round((2 + next() * 11) * MINUTE)
  const tier: SizeTier = next() > 0.8 ? "mega" : "whale"
  const taker = next() > 0.45 ? "yes" : "no"
  const price = 3_000 + Math.round(next() * 40) * 100
  const cost = dollars(
    tier === "mega" ? 5_200 + next() * 9_000 : 1_050 + next() * 3_600
  )
  return {
    id: `sample-past-${i}`,
    ticker: formatMarket(
      isHourly
        ? {
            series: "KXBTCD",
            closeTs,
            strike: { kind: "above", floor: 49_999.99 + (i % 4) * 250 },
          }
        : { series: "KXBTC15M", closeTs, strike: { kind: "updown" } }
    ),
    ts: closeTs - msToClose,
    taker,
    qty: Math.round(cost / price),
    avgPrice: price,
    worstPrice: price + (taker === "yes" ? 200 : -200),
    cost,
    effective: cost,
    tier,
    prints: 3 + Math.floor(next() * 14),
    levels: 1 + Math.floor(next() * 3),
    sweep: false,
    tail: false,
    direction: taker === "yes" ? 1 : -1,
    msToClose,
  }
})

export const sampleFlowHistory: FlowHistoryData = {
  ts: SAMPLE_NOW,
  from: FROM,
  totals,
  days,
  whales,
  sealed: SEALED,
}

/** Kalshi has gone quiet in the middle of a window: what was counted is no longer the whole story. */
export const unknownFlowDesk: Desk = {
  ...sampleDesk,
  current: sampleDesk.current && {
    ...sampleDesk.current,
    flow: null,
    flowState: "unknown",
  },
}
