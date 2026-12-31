/**
 * Both bots at work, for the scene "trading": the one on paper trades five contract types of
 * two asset classes, and the one with real money is off with two strategies assigned. Their
 * trades of the last days are in the database, and the tests that they are held against in
 * file storage, so that every verdict comes up: worse, better, as tested, too early, and no
 * test. Every number is made up.
 */
import {
  type BotTurn,
  DEFAULT_LIMITS,
  type Fill,
  type Order,
  type Position,
} from "@ktrader/core"
import { market } from "@ktrader/core/flow/testing"
import {
  type LegStatus,
  orderPrefix,
  type PlanLeg,
} from "@ktrader/core/plan-legs"
import { newClientId } from "@ktrader/core/risk/order-machine"
import { summarizeDays } from "@ktrader/core/sim/stats"
import { bodyHash, findVersion } from "@ktrader/core/strategy/catalog"
import { CONTRACT } from "@ktrader/core/units"
import {
  type DocumentStore,
  publishDataset,
  saveBotHistory,
  saveShard,
  type Viewer,
} from "@ktrader/db"
import type { Db } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import {
  currentWindow,
  formatMarket,
  nextEvents,
} from "@ktrader/kalshi/tickers"
import { windowAt } from "@ktrader/live/testing/fake-past"
import { writeSampleScores } from "@ktrader/live/testing/scores"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"
import { saveTrack } from "@ktrader/live/testing/track"

import { strategyOf } from "../app/bot/plan-set"
import type { BotSide } from "../app/bot/side"
import { BOT_SAMPLE_NOW } from "./bot-desk-folder"
import { legOf, turnOn } from "./bot-set"
import { openPostgres } from "./journal-lab-samples"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** What one contract costs in every trade here, and its fee, in price units. */
const PRICE = 6_000
const FEE = 100

interface Part {
  id: string
  version: string
  series: string
  share: number
  /** On how many of the last days it traded, and how often a day. */
  days: number
  trades: number
  /** How many of a day's trades won. */
  wins: (day: number) => number
  /** The same for its test: 30 days of 20 trades. Null while nobody tested it there. */
  tested: ((day: number) => number) | null
}

const PARTS: Record<BotSide, readonly Part[]> = {
  paper: [
    // The test won 14 of 20, and the bot every second one.
    {
      ...{ id: "btc", version: "learned-odds@12", series: "KXBTC15M" },
      ...{ share: 0.3, days: 12, trades: 4, wins: () => 2 },
      tested: (day) => 13 + (day % 3),
    },
    {
      ...{ id: "hour", version: "ladder-above-98@1", series: "KXBTCD" },
      ...{ share: 0.1, days: 3, trades: 2, wins: (day) => 1 + (day % 2) },
      tested: () => 14,
    },
    {
      ...{ id: "eth", version: "learned-odds@13", series: "KXETH15M" },
      ...{ share: 0.2, days: 12, trades: 5, wins: (day) => 4 + (day % 2) },
      tested: (day) => 12 + (day % 3),
    },
    {
      ...{ id: "sol", version: "learned-odds@13", series: "KXSOL15M" },
      ...{ share: 0.2, days: 12, trades: 6, wins: (day) => 3 + (day % 3) },
      tested: (day) => 12 + (day % 3),
    },
    {
      ...{ id: "spx", version: "ladder-above-98@1", series: "KXINXU" },
      ...{ share: 0.2, days: 2, trades: 3, wins: () => 2, tested: null },
    },
  ],
  real: [
    {
      ...{ id: "btc", version: "learned-odds@10", series: "KXBTC15M" },
      ...{ share: 0.5, days: 9, trades: 4, wins: (day) => 2 + (day % 3) },
      tested: (day) => 13 + (day % 3),
    },
    {
      ...{ id: "late", version: "above-98@1", series: "KXBTC15M" },
      ...{ share: 0.5, days: 0, trades: 0, wins: () => 0 },
      tested: (day) => 12 + (day % 2),
    },
  ],
}

const isUpDown = (series: string): boolean =>
  factsOf(series).kind.id.startsWith("updown")

const ruleOf = (version: string) => {
  const found = findVersion(version)
  if (!found) throw new Error(`There is no ${version}.`)
  return found.rule
}

/** What the owner assigned to each bot. */
export const tradingLegs = (side: BotSide): PlanLeg[] =>
  PARTS[side].map(({ id, version, series, share }) => ({
    id,
    rule: ruleOf(version),
    markets: [{ series, share }],
  }))

/** Contracts a trade: the bot on paper has more money. */
const SIZE: Record<BotSide, number> = {
  paper: 20 * CONTRACT,
  real: 2 * CONTRACT,
}

/**
 * The market of a past trade, closed before the time of the scene, 2:22 PM in New York: up-or-down
 * ones from a quarter past noon, a quarter of an hour apart, hourly ones from 11 AM.
 */
function pastMarket(series: string, day: number, trade: number) {
  const noon = Math.floor((BOT_SAMPLE_NOW - 18 * HOUR) / DAY) * DAY + 17 * HOUR
  const first = isUpDown(series) ? noon + 15 * MINUTE : noon - HOUR
  const closeTs =
    first - day * DAY + trade * (isUpDown(series) ? 15 * MINUTE : HOUR)
  const ticker = formatMarket({
    series,
    closeTs,
    strike: isUpDown(series)
      ? { kind: "updown" }
      : { kind: "above", floor: 88_099.99 },
  })
  return { ticker, closeTs }
}

const tradesOf = ({ series, days, trades, wins }: Part) =>
  Array.from({ length: days }, (_, day) => day).flatMap((day) =>
    Array.from({ length: trades }, (_, trade) => ({
      ...pastMarket(series, day, trade),
      won: trade < wins(day),
    }))
  )

const runIdOf = (side: BotSide): string => `${side}-trading`

/** A run of each bot with its trades, and how their markets ended. Both bots share one database. */
export async function writeTradingRecords(viewer: Viewer): Promise<Db> {
  const { db } = await openPostgres()
  const ended = new Map<string, { closeTs: number; series: string }>()
  for (const side of ["paper", "real"] as const) {
    const runId = runIdOf(side)
    const fills = PARTS[side].flatMap((part) =>
      tradesOf(part).map(({ ticker, closeTs, won }, n): Fill => {
        ended.set(ticker, { closeTs, series: part.series })
        return {
          ...{ id: `${runId}-${part.id}-${n}`, orderId: `${runId}-${n}` },
          clientId: newClientId(orderPrefix(runId, part.id), ticker, n),
          ...{ ticker, qty: SIZE[side], maker: false },
          // Every market ends with YES, so the winners bought YES and the losers NO.
          ...(won
            ? { book: "bid" as const, price: PRICE }
            : { book: "ask" as const, price: 10_000 - PRICE }),
          fee: FEE * SIZE[side],
          ts: closeTs - 6 * MINUTE,
        }
      })
    )
    await saveBotHistory(db, viewer, {
      run: {
        id: runId,
        mode: side === "real" ? "live" : "paper",
        plan: { kind: "set", legs: tradingLegs(side) },
        ...{ limits: DEFAULT_LIMITS, limitChanges: [], pnl: 0, fees: 0 },
        startedTs: BOT_SAMPLE_NOW - 14 * DAY,
        updatedTs: BOT_SAMPLE_NOW,
        ...{ endedTs: null, stopReason: null },
      },
      ...{ orders: [], fills, equity: [] },
    })
  }
  await db.insert(outcomes).values(
    Array.from(ended, ([ticker, { closeTs, series }]) => ({
      ...{ ticker, eventTicker: "SAMPLE", seriesTicker: series },
      kind: isUpDown(series) ? ("updown" as const) : ("above" as const),
      ...{ openTs: closeTs - 15 * MINUTE, closeTs, floorStrike: 88_400 },
      ...{ capStrike: null, settledAt: 88_431.5, result: "yes" as const },
      ...{ volume: 1_000, settledTs: closeTs + MINUTE },
      recordedTs: closeTs + MINUTE,
    }))
  )
  return db
}

/** K Profit Scores of the last night: two versions pass the bar on each coin, and one is far behind. */
const SCORES: Readonly<Record<string, number>> = {
  "learned-odds@13": 62,
  "learned-odds@12": 58,
  "above-98@1": 21,
}

async function writeScoredNights(
  store: DocumentStore,
  viewer: Viewer
): Promise<void> {
  const profits = Object.fromEntries(
    Object.entries(SCORES).map(([id, profit]) => [bodyHash(ruleOf(id)), profit])
  )
  for (const [id, title] of [
    ["btc-15m", "Bitcoin, 15 minutes"],
    ["eth-15m", "Ethereum, 15 minutes"],
  ] as const) {
    await publishDataset(
      store,
      {
        ...{ id, title, kind: "updown", stepMs: MINUTE },
        ...{ lockedFrom: BOT_SAMPLE_NOW, source: "Made up for a test." },
      },
      [await saveShard(store, id, [windowAt(BOT_SAMPLE_NOW - DAY, 0.5)])]
    )
    await writeSampleScores(store, viewer, id, profits, BOT_SAMPLE_NOW - DAY)
  }
}

/** What each strategy made in its test, on every contract type that a part trades. */
export async function writeTradingTests(
  store: DocumentStore,
  viewer: Viewer
): Promise<void> {
  await writeScoredNights(store, viewer)
  const through = BOT_SAMPLE_NOW - HOUR
  const tested = [...PARTS.paper, ...PARTS.real]
  for (const series of new Set(tested.map((part) => part.series))) {
    const versions = tested.flatMap((part) =>
      part.series === series && part.tested !== null
        ? [
            {
              hash: bodyHash(ruleOf(part.version)),
              from: through - 30 * DAY,
              days: sampleDays(BOT_SAMPLE_NOW, 30, 20, PRICE, part.tested),
            },
          ]
        : []
    )
    if (versions.length > 0)
      await saveStrategies(store, viewer, series, { through, versions })
  }
  await saveTrack(store, viewer, trackLines())
}

/** What the hourly job wrote down of these trades: every day beside the test that was known then. */
const trackLines = () =>
  (["paper", "real"] as const).flatMap((side) =>
    PARTS[side].flatMap(({ version, series, days, trades, wins, tested }) => {
      const test =
        tested === null
          ? null
          : summarizeDays(sampleDays(BOT_SAMPLE_NOW, 30, 20, PRICE, tested))
      const contracts = SIZE[side] / CONTRACT
      return sampleDays(BOT_SAMPLE_NOW, days, trades, PRICE, wins).map(
        ({ qty, paid, fees, pnl, ...day }) => ({
          ...{ side, strategy: bodyHash(ruleOf(version)), series },
          ...{ runs: [runIdOf(side)], test, profit: null },
          live: {
            ...day,
            qty: qty * contracts,
            squares: trades * SIZE[side] ** 2,
            ...{ paid: paid * contracts, fees: fees * contracts },
            pnl: pnl * contracts,
          },
        })
      )
    })
  )

/** What each strategy of the paper bot says of its own trades. */
export const TRADING_LEGS: LegStatus[] = PARTS.paper.map((part) =>
  legOf(
    {
      id: part.id,
      strategy: strategyOf(ruleOf(part.version)),
      markets: [{ series: part.series, share: part.share }],
    },
    tradesOf(part).length * FEE * SIZE.paper,
    tradesOf(part).map(({ closeTs, won }) => ({
      ...{ ts: closeTs, orders: 1, qty: SIZE.paper },
      expected: 300 * SIZE.paper,
      made: ((won ? 10_000 : 0) - PRICE - FEE) * SIZE.paper,
    }))
  )
)

/** The contract of a series that trades at the time of the scene. */
function openOn(series: string) {
  if (isUpDown(series)) {
    const window = currentWindow(BOT_SAMPLE_NOW)
    if (!window) throw new Error("A window is open at this time.")
    const { openTs, closeTs } = window
    const ticker = formatMarket({ series, closeTs, strike: { kind: "updown" } })
    return market({ ticker, openTs, closeTs })
  }
  const [hour] = nextEvents("KXBTCD", BOT_SAMPLE_NOW, 1)
  if (!hour) throw new Error(`${series} trades at this time.`)
  const { eventTicker, openTs, closeTs } = hour
  const floorStrike = 88_099.99
  const ticker = formatMarket({
    ...{ series, closeTs },
    strike: { kind: "above", floor: floorStrike },
  })
  return market({
    ...{ ticker, eventTicker, kind: "above", floorStrike, openTs, closeTs },
  })
}

const quarter = Math.floor(BOT_SAMPLE_NOW / (15 * MINUTE)) * 15 * MINUTE

/** The newest decisions: Ethereum was bought a minute ago, and everything else is too dear. */
export const TRADING_TURNS: BotTurn[] = [5, 6, 7].flatMap((minutes) =>
  PARTS.paper.map(({ id, version, series }) =>
    turnOn(id, ruleOf(version), openOn(series), {
      turn: quarter + minutes * MINUTE,
      ...(id === "eth" && minutes === 6
        ? { ask: 8_000, odds: 0.92 }
        : { ask: 8_400 + 100 * minutes, odds: 0.85 + minutes / 200 }),
    })
  )
)

/** Two trades that wait for their result. */
export const TRADING_POSITIONS: Position[] = [
  {
    ...{ ticker: openOn("KXETH15M").ticker, qty: 12 * CONTRACT },
    ...{ cost: 9_600_000, realized: 0, fees: 140_000 },
  },
  {
    ...{ ticker: openOn("KXBTCD").ticker, qty: 25 * CONTRACT },
    ...{ cost: 24_750_000, realized: 0, fees: 20_000 },
  },
]

/** An order that waits in the book. */
export const TRADING_ORDER: Order = {
  clientId: newClientId(
    orderPrefix(runIdOf("paper"), "sol"),
    openOn("KXSOL15M").ticker,
    9
  ),
  ...{ orderId: "paper-9", ticker: openOn("KXSOL15M").ticker },
  ...{ book: "bid", price: 5_500, qty: 8 * CONTRACT, tif: "gtc" },
  ...{ postOnly: false, reduceOnly: false },
  ...{ expiresTs: BOT_SAMPLE_NOW + 8_000, status: "resting" },
  ...{ filledQty: 0, avgPrice: null, fees: 0, error: null },
  createdTs: BOT_SAMPLE_NOW - 4_000,
  updatedTs: BOT_SAMPLE_NOW - 2_000,
  reason: "The combined odds beat the price by 2.2¢ after the fee",
}
