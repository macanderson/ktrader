/**
 * Two strategies of one paper bot, for the scene "hours": one on Bitcoin's 15-minute
 * windows, and one on whole hours of its price levels. It is the last quarter of the hour
 * that ends at 3 PM, a minute and a half after the second one bought.
 *
 * With what the Strategies page shows of the second one: its nightly test, and what it
 * would have made on the newest days. Every number is made up.
 */
import { type BotTurn, defaultPlan, type Position } from "@ktrader/core"
import { market } from "@ktrader/core/flow/testing"
import type { LegStatus } from "@ktrader/core/plan-legs"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { SCORING } from "@ktrader/core/sim/scoring"
import { emptyTurn } from "@ktrader/core/sim/turn-reading"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import { bitcoinDays } from "@ktrader/core/testing/bitcoin-days"
import { CONTRACT, DOLLAR } from "@ktrader/core/units"
import {
  type DocumentStore,
  publishDataset,
  saveShard,
  updateDocument,
  type Viewer,
} from "@ktrader/db"
import { BITCOIN_15M, BITCOIN_HOURLY } from "@ktrader/kalshi/coins"
import {
  currentWindow,
  formatMarket,
  nextEvents,
} from "@ktrader/kalshi/tickers"
import { scoresDocument } from "@ktrader/live/scores"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"

import { type SetLeg, strategyOf } from "../app/bot/plan-set"
import { BOT_SAMPLE_NOW } from "./bot-desk-folder"
import { legOf, turnOn } from "./bot-set"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const [LEVELS] = BITCOIN_HOURLY

/** Half past 2:48 in the afternoon in New York. */
export const HOURS_NOW = BOT_SAMPLE_NOW + 26 * MINUTE

const [WINDOW, LADDER]: [SetLeg, SetLeg] = [
  {
    id: "btc",
    strategy: strategyOf(defaultPlan().rule),
    markets: [{ series: BITCOIN_15M.series, share: 0.5 }],
  },
  {
    id: "hour",
    strategy: strategyOf(LADDER_ABOVE_98),
    markets: [{ series: LEVELS, share: 0.25, grows: true }],
  },
]
/** What the owner assigned, as the page's own command names it. */
export const HOURS_SENT: SetLeg[] = [WINDOW, LADDER]

export const HOURS_LEGS: LegStatus[] = [
  legOf(WINDOW, 420_000, [
    {
      ts: HOURS_NOW - 62 * MINUTE,
      orders: 1,
      qty: 6 * CONTRACT,
      expected: 480_000,
      made: 2_150_000,
    },
  ]),
  // An hour before, 25 contracts for 99 cents each paid a dollar.
  legOf(LADDER, 20_000, [
    {
      ts: HOURS_NOW - 48 * MINUTE,
      orders: 1,
      qty: 25 * CONTRACT,
      expected: 160_000,
      made: 230_000,
    },
  ]),
]

const [hour] = nextEvents(LEVELS, HOURS_NOW, 1)
const quarter = currentWindow(HOURS_NOW)
if (hour === undefined || quarter === null)
  throw new Error("Both trade at this time.")
const { closeTs } = hour

const levelAt = (floorStrike: number) =>
  market({
    ticker: formatMarket({
      series: LEVELS,
      closeTs,
      strike: { kind: "above", floor: floorStrike },
    }),
    eventTicker: hour.eventTicker,
    ...{ kind: "above", floorStrike, openTs: hour.openTs, closeTs },
  })
/** The one that the strategy buys: "Bitcoin at $88,100 or above". */
const BOUGHT = levelAt(88_099.99)

/** This many minutes into the last quarter. */
const at = (minutes: number): number => quarter.openTs + minutes * MINUTE
const { rule } = defaultPlan()
const upDown = market({
  ticker: quarter.ticker,
  openTs: quarter.openTs,
  closeTs: quarter.closeTs,
})

/** The newest decisions. After its only buy the ladder rule looks no more, and the bot says so of every later minute. */
export const HOURS_TURNS: BotTurn[] = [
  turnOn("btc", rule, upDown, { turn: at(1), ask: 8_400, odds: 0.85 }),
  turnOn("hour", LADDER_ABOVE_98, levelAt(88_199.99), {
    ...{ turn: at(1), ask: 9_900, odds: 0.991 },
  }),
  turnOn("btc", rule, upDown, { turn: at(2), ask: 8_600, odds: 0.86 }),
  {
    ...turnOn("hour", LADDER_ABOVE_98, BOUGHT, {
      ...{ turn: at(2), ask: 9_900, odds: 0.999 },
    }),
    qty: 25 * CONTRACT,
  },
  turnOn("btc", rule, upDown, { turn: at(3), ask: 8_800, odds: 0.88 }),
  {
    ...emptyTurn(BOUGHT, at(3), at(3) + 7_000, "missed"),
    ...{ leg: "hour", refused: null },
  },
]

/** What it holds: 25 contracts for 99 cents each. */
export const HOURS_POSITIONS: Position[] = [
  {
    ticker: BOUGHT.ticker,
    qty: 25 * CONTRACT,
    cost: 24_750_000,
    realized: 0,
    fees: 20_000,
  },
]

/** The nightly test of the ladder rule, and its trades of the newest days. */
export async function writeHourlyResults(
  store: DocumentStore,
  viewer: Viewer
): Promise<void> {
  const id = "btc-hourly"
  const hash = bodyHash(LADDER_ABOVE_98)
  const through = BOT_SAMPLE_NOW - HOUR
  const [day] = bitcoinDays({ seed: 1, days: 1, firstDay: through, levels: 1 })
  await publishDataset(
    store,
    {
      id,
      title: "Bitcoin, hourly levels",
      kind: "above",
      stepMs: MINUTE,
      lockedFrom: BOT_SAMPLE_NOW + 2 * DAY,
      source: "Made up for a test.",
    },
    [await saveShard(store, id, day?.hourly.slice(0, 1) ?? [])]
  )
  const start = 100 * DOLLAR
  await updateDocument(store, scoresDocument(viewer, id), () => ({
    strategies: {
      [hash]: {
        parts: [{ hash, share: 1 }],
        ...{
          testedTs: BOT_SAMPLE_NOW - 2 * HOUR,
          version: "1",
          scoring: SCORING,
        },
        ...{ from: through - 60 * DAY, through, days: 60 },
        stats: {
          ...{ trades: 840, markets: 840, days: 60, net: 34, margin: 41 },
          ...{ t: 1.6, winRate: 0.995, avgPaid: 9_850, pnl: 2_860_000 },
          ...{ fees: 840_000, maxDrawdown: 2 * DOLLAR },
          ...{ worstDay: -1 * DOLLAR, bestDay: 120_000 },
        },
        verdict: "could_be_luck" as const,
        account: {
          start,
          end: 190 * DOLLAR,
          days: 60,
          kScores: {
            ...{ profit: 38, safety: 66, days: 90, paths: 2_000, start },
            ...{ low: 120 * DOLLAR, middle: 260 * DOLLAR, high: 540 * DOLLAR },
            ...{ profitable: 0.93, dead: 0, fall: 0.27 },
          },
        },
      },
    },
  }))
  await saveStrategies(store, viewer, LEVELS, {
    through,
    versions: [
      {
        hash,
        from: through - 45 * DAY,
        // One hour in fifteen days pays nothing.
        days: sampleDays(BOT_SAMPLE_NOW, 45, 14, 9_850, (day) =>
          day % 15 === 7 ? 13 : 14
        ),
      },
    ],
  })
}
