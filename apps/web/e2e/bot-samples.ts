/**
 * The bot's documents for the tests of the Bot page. Every number is made up:
 * none of it is market data, and no bot ran.
 *
 * The documents are written by the same code that writes the real ones
 * (`writeBotStatus`, `appendSignals`, `saveBotHistory`, and the page's own
 * commands), into stand-ins that live in this process. `app/api/bot/tools.ts`
 * reads them only on a server started with `KTRADER_SAMPLE_RECORDS=1`, never
 * on Vercel, and only for a request that names one of them in a cookie.
 *
 * A name is `bot-<scene>`, or `bot-<scene>.<key>` for documents of one's own:
 * a test that gives commands changes them, and tests run side by side. A scene
 * is about one of the two bots, and the other one has not reported yet. "trading", "many"
 * and "compared" are about all of them.
 */
import { randomUUID } from "node:crypto"

import {
  type ActivityLine,
  type BotStatus,
  type BotMoney,
  type BotStatusDetails,
  DEFAULT_EDGE,
  DEFAULT_LIMITS,
  defaultPlan,
  type EdgeStatus,
  type EdgeTally,
  edgeSentence,
  type EquityPoint,
  type Fill,
  type Order,
  planFor,
  readEdge,
  type RiskLimits,
  ruleChecksum,
  type SignalEntry,
  type SignalLine,
  type BacktestStats,
  type Rule,
} from "@ktrader/core"
import { withEnded } from "@ktrader/core/go-live/ended-paper-runs"
import {
  countMarket,
  openPaperRecord,
  type PaperRecord,
  summaryOf,
} from "@ktrader/core/go-live/paper-record"
import {
  PAPER_RUN,
  PAPER_RUN_LIMITS,
  PAPER_RUN_PLAN,
} from "@ktrader/core/go-live/paper-run"
import { orderPrefix, type PlanLeg } from "@ktrader/core/plan-legs"
import type { BotRelease } from "@ktrader/core/release"
import { newClientId } from "@ktrader/core/risk/order-machine"
import { SCORING } from "@ktrader/core/sim/scoring"
import {
  bodyHash,
  findVersion,
  STRATEGY_VERSIONS,
} from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import {
  activityOf,
  appendSignals,
  assignSet,
  chainSignal,
  changeBotControl,
  changeBotRelease,
  type Db,
  type DocumentStore,
  folderStore,
  getViewer,
  memoryStore,
  NO_SIGNALS,
  publishDataset,
  readBotControl,
  recordTrial,
  saveBotHistory,
  saveRule,
  saveShard,
  updateDocument,
  type Viewer,
  writeBotStatus,
} from "@ktrader/db"
import { outcomes } from "@ktrader/db/schema"
import { TESTED_SERIES } from "@ktrader/kalshi/coins"
import { formatMarket } from "@ktrader/kalshi/tickers"
import { scoresDocument } from "@ktrader/live/scores"
import { windowAt } from "@ktrader/live/testing/fake-past"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"

import { sendCommand } from "../app/api/bot/service"
import type { BotTools } from "../app/api/bot/service"
import type { BotOwner, BotSide } from "../app/bot/side"
import type { RunView } from "../lib/backtest/api"
import { recordName } from "../lib/backtest/server/record"
import { BOT_SAMPLE_NOW, deskFolder } from "./bot-desk-folder"
import {
  HOURS_LEGS,
  HOURS_NOW,
  HOURS_POSITIONS,
  HOURS_SENT,
  HOURS_TURNS,
  writeHourlyResults,
} from "./bot-hours"
import { COMPARED } from "./bot-compared"
import { writeManyBots } from "./bot-many"
import { SET_LEGS, SET_SENT, SET_TURNS } from "./bot-set"
import { writeSetupTests } from "./bot-setup-tests"
import {
  TRADING_LEGS,
  TRADING_ORDER,
  TRADING_POSITIONS,
  TRADING_TURNS,
  tradingLegs,
  writeTradingRecords,
  writeTradingTests,
} from "./bot-trading"
import { writeWatch } from "./bot-watch"
import { SAMPLE_COMMIT } from "./sample-commit"
import { openPostgres } from "./journal-lab-samples"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DOLLAR = 1_000_000
/** In hundredths of a contract. */
const CONTRACT = 100

export const BOT_SCENES = [
  /** Trading on paper: a position, a waiting order, a signal log that adds up, a history in the database. */
  "running",
  /** The same bot four minutes after its last sign of life. */
  "silent",
  /** Saved books that cannot be read: stopped, with the last numbers it knew. */
  "halted",
  /** Stopped over an order that nobody can find. */
  "lost",
  /** A line of the signal log was changed after it was written. */
  "broken",
  /** A bot that runs and was never started. No database. */
  "off",
  /** File storage that no bot has written to yet. */
  "new",
  /** File storage that does not answer. */
  "failed",
  /** Four months into the paper run, with its first verdict and the followed days of every strategy. Another one was over when it began. No database. */
  "proof",
  /** A paper bot that a test runs next to the browser: see `bot-desk.ts`. No database. */
  "desk",
  /** Real money: a bot that has its key, shows the cash at Kalshi and was never started. No database. */
  "ready",
  /** The same bot in its newest version, with the nightly tests of our setups. It can trade every one of them. No database. */
  "choose",
  /** Real money: a bot without a key that may trade. No database. */
  "nokey",
  /** Real money: started until the owner stops it, and holding a contract. No database. */
  "live",
  /** Real money: a bot that a test runs next to the browser, on a stand-in for Kalshi with two accounts: see `bot-desk.ts`. No database. */
  "accounts",
  /** Trading on paper, and a new version of the bot is ready on its server. No database. */
  "update",
  /** For the Strategies page: results of the strategies, a saved rule, backtests and runs of both bots. */
  "strategies",
  /** The same results, and a paper bot that traded two strategies at once: one on Bitcoin and one on Ethereum. */
  "several",
  /** Trading two strategies on paper, each on its coin with half the stake, and what each made: see `bot-set.ts`. No database. */
  "set",
  /** Two strategies on paper, the second one on whole hours of price levels, with its results for the Strategies page: see `bot-hours.ts`. It is 26 minutes later than in the others. No database. */
  "hours",
  /** Both bots, over several contract types and asset classes, with the trades of two weeks and their tests: see `bot-trading.ts`. */
  "trading",
  /** Two bots with real money that share the capital and three on paper, with their runs and tests, in one storage: see `bot-many.ts`. */
  "many",
  /** The same with runs of 24 days, long enough for every verdict of the comparison: see `bot-compared.ts`. */
  "compared",
] as const
export type BotScene = (typeof BOT_SCENES)[number]

/** The scenes about real money. The others are about the bot on paper. */
const WITH_REAL_MONEY: readonly BotScene[] = [
  "ready",
  "choose",
  "nokey",
  "live",
  "accounts",
]
/** The scenes whose documents a bot next to the browser writes. */
const isBesideABot = (scene: BotScene): scene is "desk" | "accounts" =>
  scene === "desk" || scene === "accounts"
const sideOfScene = (scene: BotScene): BotSide =>
  WITH_REAL_MONEY.includes(scene) ? "real" : "paper"

/** Ten orders a day for 120 days, which made 5 cents a contract or lost 4 in turns. */
const sampleRecord = (openedTs: number): PaperRecord =>
  Array.from({ length: 120 }, (_, day) => day).reduce((record, day) => {
    const ts = openedTs + (day + 0.5) * 24 * HOUR
    return countMarket(record, {
      ts,
      closeTs: ts,
      orders: 10,
      qty: 1_000 * CONTRACT,
      pnl: (day % 2 === 0 ? 50 : -40) * DOLLAR,
    })
  }, openPaperRecord(openedTs))

const isScene = (name: string): name is BotScene =>
  (BOT_SCENES as readonly string[]).includes(name)

/** The run of the samples. It started at five past one. */
const RUN_START = BOT_SAMPLE_NOW - 77 * MINUTE - 30 * SECOND
export const SAMPLE_RUN = `r${RUN_START.toString(36)}`
const CHECKSUM = ruleChecksum(defaultPlan().rule)

/**
 * What the owner of these scenes has set, on paper and with real money. It is
 * written out here, because the settings of a new account may change at any
 * time and these scenes are not about them.
 */
const PAPER_SETTINGS: { money: BotMoney; limits: RiskLimits } = {
  money: {
    bankroll: 1_000 * DOLLAR,
    openedTs: 0,
    sizing: { kind: "kelly", fraction: 0.5 },
    minTrade: 10 * DOLLAR,
    maxTrade: 250 * DOLLAR,
  },
  limits: {
    maxOrderContracts: 10_000,
    maxMarketLoss: 250 * DOLLAR,
    maxOpenLoss: 500 * DOLLAR,
    maxDailyLoss: 500 * DOLLAR,
    maxTotalLoss: 1_000 * DOLLAR,
    maxDrawdown: 1_000 * DOLLAR,
    maxOrdersPerMinute: 60,
    maxOpenOrders: 20,
    maxQuoteAgeMs: 5_000,
    minSecondsToClose: 5,
  },
}
const REAL_SETTINGS: { money: BotMoney; limits: RiskLimits } = {
  money: {
    bankroll: 0,
    openedTs: 0,
    sizing: { kind: "contracts", contracts: 10 },
    minTrade: 0,
    maxTrade: null,
  },
  limits: {
    maxOrderContracts: 10,
    maxMarketLoss: null,
    maxOpenLoss: null,
    maxDailyLoss: 60 * DOLLAR,
    maxTotalLoss: null,
    maxDrawdown: null,
    maxOrdersPerMinute: null,
    maxOpenOrders: null,
    maxQuoteAgeMs: 5_000,
    minSecondsToClose: 5,
  },
}

/**
 * What the sample bot measured of its strategy. The numbers are made up: 200
 * settled orders of 5 contracts each made $10.00, where the strategy expected
 * $40.00 of them. With the strategy's own estimate counted in, that is 88% of
 * the edge.
 */
const SAMPLE_TALLY: EdgeTally = {
  ts: BOT_SAMPLE_NOW,
  orders: 200,
  contracts: 1_000,
  expected: 8 * DOLLAR,
  made: 2 * DOLLAR,
  expectedMoney: 40 * DOLLAR,
  madeMoney: 10 * DOLLAR,
}
const MEASURED = readEdge(SAMPLE_TALLY, BOT_SAMPLE_NOW, DEFAULT_EDGE)

/** What a bot says about it. Only a size by the edge follows the measured edge. */
const measuredEdge = (follows: boolean): EdgeStatus => ({
  ...MEASURED,
  follows,
  sentence: edgeSentence(MEASURED, follows),
})

const windowClosing = (closeTs: number, series = "KXBTC15M"): string =>
  formatMarket({ series, closeTs, strike: { kind: "updown" } })

/** The window from 1:15 to 1:30, the one from 1:45 to 2:00, and the open one from 2:15 to 2:30. */
const FIRST = Date.UTC(2026, 11, 28, 18, 30)
const SECOND_WINDOW = Date.UTC(2026, 11, 28, 19)
const OPEN = Date.UTC(2026, 11, 28, 19, 30)

const quoteAt = (ts: number, bid: number, ask: number) => ({
  ts,
  bid,
  bidQty: 4_200,
  ask,
  askQty: 3_100,
})

/** What the bot would have written to its log by now, in order. */
function sampleLines(): SignalLine[] {
  const bought = FIRST - 11 * MINUTE - 56 * SECOND
  const held = SECOND_WINDOW - 9 * MINUTE - 12 * SECOND
  const sold = OPEN - 12 * MINUTE - 20 * SECOND
  return [
    {
      kind: "run",
      ts: RUN_START,
      runId: SAMPLE_RUN,
      mode: "paper",
      rule: { checksum: CHECKSUM, counted: false },
      limits: DEFAULT_LIMITS,
    },
    {
      kind: "signal",
      ts: bought,
      runId: SAMPLE_RUN,
      ticker: windowClosing(FIRST),
      closeTs: FIRST,
      side: "yes",
      reason: "The combined odds beat the price by 3.1¢ after the fee",
      quote: quoteAt(bought - 400, 5_200, 5_400),
      book: {
        ts: bought - 400,
        bids: [
          [5_200, 4_200],
          [5_100, 9_000],
        ],
        asks: [
          [5_400, 3_100],
          [5_500, 12_000],
        ],
      },
      model: 0.61,
      blended: 0.585,
      index: 88_412.5,
      order: {
        clientId: `${SAMPLE_RUN}-1`,
        book: "bid",
        price: 5_400,
        qty: 500,
        expiresTs: bought + 3 * SECOND,
      },
      refused: null,
    },
    {
      kind: "fill",
      ts: bought + 300,
      signal: 2,
      clientId: `${SAMPLE_RUN}-1`,
      price: 5_400,
      qty: 500,
      fee: 90_000,
      maker: false,
      fillTs: bought + 260,
    },
    {
      kind: "order",
      ts: bought + 320,
      signal: 2,
      clientId: `${SAMPLE_RUN}-1`,
      status: "filled",
      filledQty: 500,
      error: null,
    },
    {
      kind: "quote",
      ts: bought + MINUTE,
      signal: 2,
      ticker: windowClosing(FIRST),
      afterMs: 60_000,
      quote: quoteAt(bought + MINUTE - 200, 5_500, 5_700),
      why: null,
    },
    {
      kind: "quote",
      ts: bought + 3 * MINUTE,
      signal: 2,
      ticker: windowClosing(FIRST),
      afterMs: 180_000,
      quote: quoteAt(bought + 3 * MINUTE - 900, 5_800, 6_000),
      why: null,
    },
    {
      kind: "quote",
      ts: bought + 5 * MINUTE,
      signal: 2,
      ticker: windowClosing(FIRST),
      afterMs: 300_000,
      quote: quoteAt(bought + 5 * MINUTE - 100, 6_100, 6_400),
      why: null,
    },
    {
      kind: "signal",
      ts: held,
      runId: SAMPLE_RUN,
      ticker: windowClosing(SECOND_WINDOW),
      closeTs: SECOND_WINDOW,
      side: "yes",
      reason: "The combined odds beat the price by 1.4¢ after the fee",
      quote: quoteAt(held - 2_400, 4_100, 4_300),
      book: null,
      model: 0.47,
      blended: 0.452,
      index: 88_390.1,
      order: null,
      refused: "The price is 2.4 seconds old. The limit is 2 seconds.",
    },
    {
      kind: "signal",
      ts: sold,
      runId: SAMPLE_RUN,
      ticker: windowClosing(OPEN),
      closeTs: OPEN,
      side: "no",
      reason: "The combined odds beat the price by 2.2¢ after the fee",
      quote: quoteAt(sold - 300, 6_300, 6_500),
      book: {
        ts: sold - 300,
        bids: [
          [6_300, 4_200],
          [6_200, 7_500],
        ],
        asks: [[6_500, 3_100]],
      },
      model: 0.58,
      blended: 0.598,
      index: 88_455.9,
      order: {
        clientId: `${SAMPLE_RUN}-2`,
        book: "ask",
        price: 6_300,
        qty: 1_000,
        expiresTs: sold + 3 * SECOND,
      },
      refused: null,
    },
    {
      kind: "fill",
      ts: sold + 280,
      signal: 9,
      clientId: `${SAMPLE_RUN}-2`,
      price: 6_300,
      qty: 1_000,
      fee: 170_000,
      maker: false,
      fillTs: sold + 255,
    },
    {
      kind: "order",
      ts: sold + 300,
      signal: 9,
      clientId: `${SAMPLE_RUN}-2`,
      status: "filled",
      filledQty: 1_000,
      error: null,
    },
    {
      kind: "quote",
      ts: sold + MINUTE,
      signal: 9,
      ticker: windowClosing(OPEN),
      afterMs: 60_000,
      quote: quoteAt(sold + MINUTE - 150, 6_200, 6_400),
      why: null,
    },
    {
      kind: "quote",
      ts: sold + 3 * MINUTE,
      signal: 9,
      ticker: windowClosing(OPEN),
      afterMs: 180_000,
      quote: null,
      why: "Nobody was bidding at that moment.",
    },
  ]
}

/** The lines with their places in the chain, as `appendSignals` wants them. */
export function sampleEntries(): SignalEntry[] {
  const entries: SignalEntry[] = []
  let head = NO_SIGNALS
  for (const line of sampleLines()) {
    const entry = chainSignal(head, line)
    entries.push(entry)
    head = { seq: entry.seq, hash: entry.hash }
  }
  return entries
}

const order = (
  n: number,
  changes: Partial<Order> & Pick<Order, "ticker" | "createdTs" | "reason">
): Order => ({
  clientId: `${SAMPLE_RUN}-${n}`,
  orderId: `paper-${n}`,
  book: "bid",
  price: 5_400,
  qty: 500,
  tif: "gtc",
  postOnly: false,
  reduceOnly: false,
  expiresTs: changes.createdTs + 3 * SECOND,
  status: "filled",
  filledQty: 500,
  avgPrice: 5_400,
  fees: 90_000,
  updatedTs: changes.createdTs + 300,
  error: null,
  ...changes,
})

/** The order that waits in the book right now: it sells what the bot holds. */
const WAITING: Order = order(3, {
  ticker: windowClosing(OPEN),
  createdTs: BOT_SAMPLE_NOW - 34 * SECOND,
  reason: "Target of 8¢",
  book: "bid",
  price: 5_500,
  qty: 1_000,
  postOnly: true,
  reduceOnly: true,
  expiresTs: BOT_SAMPLE_NOW + 8 * SECOND,
  status: "resting",
  filledQty: 0,
  avgPrice: null,
  fees: 0,
  updatedTs: BOT_SAMPLE_NOW - 2 * SECOND,
})

/** An order that left and was never heard of again. */
const LOST: Order = {
  ...WAITING,
  clientId: `${SAMPLE_RUN}-6`,
  orderId: null,
  createdTs: BOT_SAMPLE_NOW - 4 * MINUTE,
  updatedTs: BOT_SAMPLE_NOW - 4 * MINUTE,
  expiresTs: BOT_SAMPLE_NOW - 4 * MINUTE + 10 * SECOND,
  status: "unknown",
}

/** Every order of the run, as the bot writes them to the database. */
export const SAMPLE_ORDERS: Order[] = [
  order(1, {
    ticker: windowClosing(FIRST),
    createdTs: FIRST - 11 * MINUTE - 56 * SECOND,
    reason: "The combined odds beat the price by 3.1¢ after the fee",
  }),
  order(2, {
    ticker: windowClosing(OPEN),
    createdTs: OPEN - 12 * MINUTE - 20 * SECOND,
    reason: "The combined odds beat the price by 2.2¢ after the fee",
    book: "ask",
    price: 6_300,
    qty: 1_000,
    filledQty: 1_000,
    avgPrice: 6_300,
    fees: 170_000,
  }),
  WAITING,
  order(4, {
    ticker: windowClosing(OPEN),
    createdTs: BOT_SAMPLE_NOW - 3 * MINUTE,
    reason: "Target of 8¢",
    price: 5_500,
    qty: 1_000,
    postOnly: true,
    reduceOnly: true,
    status: "canceled",
    filledQty: 0,
    avgPrice: null,
    fees: 0,
  }),
  order(5, {
    ticker: windowClosing(OPEN),
    createdTs: BOT_SAMPLE_NOW - 4 * MINUTE,
    reason: "Target of 8¢",
    // At or above the best offer of 65¢: it would not have waited.
    price: 6_600,
    qty: 1_000,
    postOnly: true,
    reduceOnly: true,
    status: "rejected",
    filledQty: 0,
    avgPrice: null,
    fees: 0,
    error: "The order would have traded at once, and it may only wait.",
  }),
]

const SAMPLE_FILLS: Fill[] = [
  {
    id: "paper-fill-1",
    orderId: "paper-1",
    clientId: `${SAMPLE_RUN}-1`,
    ticker: windowClosing(FIRST),
    book: "bid",
    price: 5_400,
    qty: 500,
    maker: false,
    fee: 90_000,
    ts: FIRST - 11 * MINUTE - 56 * SECOND + 260,
  },
  {
    id: "paper-fill-2",
    orderId: "paper-2",
    clientId: `${SAMPLE_RUN}-2`,
    ticker: windowClosing(OPEN),
    book: "ask",
    price: 6_300,
    qty: 1_000,
    maker: false,
    fee: 170_000,
    ts: OPEN - 12 * MINUTE - 20 * SECOND + 255,
  },
]

/** The run's profit after fees, written down every five minutes: up after the first window, down since. */
const SAMPLE_EQUITY: EquityPoint[] = [
  0, 0, 0, 0, 0, 2.21, 2.21, 2.21, 2.21, -1.4, -1.4, -4.25, -4.25, -4.25, -4.25,
].map((pnl, i) => ({
  ts: RUN_START + i * 5 * MINUTE,
  pnl: Math.round(pnl * DOLLAR),
}))

const RUNNING: BotStatus & BotStatusDetails = {
  runId: SAMPLE_RUN,
  heartbeatTs: BOT_SAMPLE_NOW - 3 * SECOND,
  revision: 0,
  mode: "paper",
  state: "running",
  stopReason: null,
  note: `Trading the rule ${CHECKSUM} on paper money.`,
  limits: PAPER_SETTINGS.limits,
  cash: 992_050_000,
  atRisk: 3_870_000,
  pnlToday: -4_250_000,
  pnlTotal: -4_250_000,
  feesTotal: 610_000,
  drawdown: 6_460_000,
  openOrders: [WAITING],
  positions: [
    {
      ticker: windowClosing(OPEN),
      qty: -1_000,
      cost: 3_700_000,
      realized: 0,
      fees: 170_000,
    },
  ],
  armedUntil: 0,
  rule: { checksum: CHECKSUM, counted: false },
  shift: {
    holder: "sample-shift",
    startedTs: BOT_SAMPLE_NOW - 12 * MINUTE,
    endsTs: null,
    leaseUntil: BOT_SAMPLE_NOW + 87 * SECOND,
  },
  signals: NO_SIGNALS,
  problem: null,
  money: PAPER_SETTINGS.money,
  paperOpenedTs: 0,
  paperRecord: null,
  endedPaperRuns: [],
  prices: { source: "kalshi", lastTs: BOT_SAMPLE_NOW - 4 * SECOND },
  positionsCheckedTs: BOT_SAMPLE_NOW - 9 * SECOND,
  quietSinceTs: null,
  strategy: bodyHash(defaultPlan().rule),
  openEnds: true,
  shares: true,
  // The cash, and what is open at what it cost.
  worth: 995_750_000,
  edge: measuredEdge(true),
}

/**
 * An older bot: it says nothing about money settings, open ends, shares of the
 * account, the measured edge or its last check of the positions, because it does
 * not know them.
 */
const {
  money: _money,
  paperOpenedTs: _openedTs,
  paperRecord: _record,
  endedPaperRuns: _ended,
  strategy: _strategy,
  openEnds: _openEnds,
  shares: _shares,
  worth: _worth,
  edge: _edge,
  positionsCheckedTs: _checkedTs,
  quietSinceTs: _quietTs,
  ...OLDER
} = RUNNING
/** What only a bot of today says of itself: it can trade everything that is on offer. */
const TODAY = { engine: ENGINE_VERSION, sets: true, grows: true }

const OFF: BotStatus = {
  ...OLDER,
  limits: DEFAULT_LIMITS,
  runId: null,
  state: "off",
  note: "The bot is switched off.",
  cash: 1_000 * DOLLAR,
  atRisk: 0,
  pnlToday: 0,
  pnlTotal: 0,
  feesTotal: 0,
  drawdown: 0,
  openOrders: [],
  positions: [],
  rule: null,
}

/** What the real-money bot says before it is started. */
const REAL_OFF: BotStatus & BotStatusDetails = {
  ...OFF,
  mode: "live",
  ...REAL_SETTINGS,
  strategy: null,
  openEnds: true,
  shares: true,
  cash: 412_380_000,
  worth: 412_380_000,
  // Nothing is measured while no strategy is on duty.
  edge: null,
}

const noAnswer = (): Promise<never> =>
  Promise.reject(new Error("This stand-in does not answer."))

const brokenStore: DocumentStore = {
  kind: "blob",
  read: noAnswer,
  write: noAnswer,
  compareAndSwap: noAnswer,
  list: noAnswer,
  remove: noAnswer,
}

/** File storage in this process that says it is a Blob store, so that the page treats it as one. */
function sampleStore(): DocumentStore {
  return { ...memoryStore(), kind: "blob" }
}

/** A set of tools with a clock that the caller can move. */
const toolsOn = (
  sample: string,
  viewer: BotOwner,
  store: DocumentStore,
  db: Db | null,
  clock: { now: number }
): BotTools => ({
  sample,
  viewer,
  caller: "person",
  store,
  openDb: () => Promise.resolve(db),
  commit: SAMPLE_COMMIT,
  now: () => clock.now,
  newId: randomUUID,
})

/** The log, with the status that names its end. */
async function writeLog(
  store: DocumentStore,
  viewer: BotOwner,
  status: BotStatus & BotStatusDetails
): Promise<BotStatus & BotStatusDetails> {
  const entries = sampleEntries()
  await appendSignals(store, viewer, entries)
  const last = entries.at(-1)
  return last
    ? { ...status, signals: { seq: last.seq, hash: last.hash } }
    : status
}

/** Changes the reason of one line the way an editor would: the line stays where it is and its hash no longer fits. */
async function changeLine(store: DocumentStore, viewer: Viewer): Promise<void> {
  const name = `bot/${viewer.userId}/signals/0000000001.jsonl`
  const found = await store.read(name)
  if (!found) throw new Error("The sample log is not there.")
  const text = new TextDecoder().decode(found.body)
  await store.write(name, text.replace("by 2.2¢", "by 9.9¢"))
}

/** The newest lines of the live log, oldest first. */
const SAMPLE_ACTIVITY: ActivityLine[] = [
  {
    ts: BOT_SAMPLE_NOW - 95 * SECOND,
    level: "warn",
    kind: "bot",
    ticker: null,
    text: "Kalshi has not started sending prices yet.",
  },
  {
    ts: BOT_SAMPLE_NOW - 90 * SECOND,
    level: "info",
    kind: "minute",
    ticker: null,
    text: "9 min left. No trade: neither side is cheap enough. Odds of UP 52.0%. UP costs 51.0¢, edge -0.7¢. DOWN costs 52.0¢, edge -5.7¢. The rule needs 1.0¢.",
  },
  {
    ts: BOT_SAMPLE_NOW - 30 * SECOND,
    level: "info",
    kind: "order",
    ticker: null,
    text: "Sent: buy 1 UP at 51.0¢ or better. The odds beat the price.",
  },
].map((line, n) => ({ ...line, id: `sample-${n + 1}` }) as ActivityLine)

/** A new version, two changes and one strategy version ahead of the one that trades. */
function sampleRelease(): BotRelease {
  const ids = STRATEGY_VERSIONS.map(({ id }) => id)
  const current = { commit: "a".repeat(40), ts: BOT_SAMPLE_NOW - 26 * HOUR }
  return {
    checkedTs: BOT_SAMPLE_NOW - MINUTE,
    current,
    ready: {
      commit: SAMPLE_COMMIT,
      ts: BOT_SAMPLE_NOW - HOUR,
      readyTs: BOT_SAMPLE_NOW - 40 * MINUTE,
      changes: ["Read the index once a second", "Say why a turn was missed"],
      count: 2,
    },
    previous: { commit: "b".repeat(40), ts: BOT_SAMPLE_NOW - 50 * HOUR },
    strategies: { [current.commit]: ids.slice(0, -1), [SAMPLE_COMMIT]: ids },
    move: null,
    problem: null,
  }
}

/** Writes what a scene's bot and its owner would have written by now. */
async function writeScene(
  scene: BotScene,
  tools: BotTools,
  clock: { now: number }
): Promise<void> {
  const { store, viewer } = tools
  if (scene === "new" || scene === "failed" || isBesideABot(scene)) return
  if (scene === "strategies" || scene === "several") {
    await writeResults(store, viewer)
    if (scene === "several")
      await assignSet(store, viewer, BOT_SAMPLE_NOW - HOUR, SAMPLE_SET)
    // A bot of today can trade every strategy that is on offer.
    return writeBotStatus(store, viewer, {
      ...{ ...OFF, ...TODAY, openEnds: true, shares: true },
      money: PAPER_SETTINGS.money,
    })
  }
  if (scene === "trading") return writeTrading(store, viewer)
  if (scene === "many" || scene === "compared")
    throw new Error("`build` writes this scene itself.")
  if (scene === "off") return writeBotStatus(store, viewer, OFF)
  // The owner's settings are there from before. Writing them is not one of the commands on the page.
  const settings =
    sideOfScene(scene) === "real" ? REAL_SETTINGS : PAPER_SETTINGS
  if (scene !== "proof")
    await changeBotControl(
      store,
      viewer,
      RUN_START - 30 * SECOND,
      () => settings
    )
  const { revision } = (await readBotControl(store, viewer)).control
  if (scene === "ready")
    return writeBotStatus(store, viewer, { ...REAL_OFF, revision })
  if (scene === "choose") {
    await writeSetupTests(store, viewer)
    const newest = {
      ...REAL_OFF,
      ...TODAY,
      cashElsewhere: 25 * DOLLAR,
      movesCash: true,
      cashStuck: "The bot moves it once it trades.",
    }
    return writeBotStatus(store, viewer, { ...newest, revision })
  }
  if (scene === "nokey") {
    const problem =
      "The bot has no Kalshi key that may trade. Store one for the bot's server and restart it."
    return writeBotStatus(store, viewer, {
      ...REAL_OFF,
      revision,
      cash: 0,
      note: problem,
      problem,
    })
  }
  if (scene === "live") {
    clock.now = RUN_START - 20 * SECOND
    // Real money starts only when its bot is there.
    await writeBotStatus(store, viewer, {
      ...REAL_OFF,
      heartbeatTs: clock.now - 3 * SECOND,
    })
    const armed = await sendCommand(tools, { kind: "arm", forMs: null })
    if (!armed.ok) throw new Error(armed.refusal.error)
    clock.now = BOT_SAMPLE_NOW
    const { control } = armed.value.reading
    return writeBotStatus(store, viewer, {
      ...REAL_OFF,
      runId: `l${SAMPLE_RUN}`,
      state: "running",
      revision: control.revision,
      note: `Trading the rule ${CHECKSUM} with real money.`,
      limits: control.limits,
      armedUntil: control.armedUntil,
      rule: { checksum: CHECKSUM, counted: false },
      strategy: bodyHash(defaultPlan().rule),
      atRisk: 3_870_000,
      pnlToday: -4_250_000,
      pnlTotal: -4_250_000,
      feesTotal: 610_000,
      drawdown: 6_460_000,
      positions: RUNNING.positions,
      worth: 416_080_000,
      // Each trade is for 10 contracts there, so no stake follows the measured edge.
      edge: measuredEdge(false),
    })
  }
  if (scene === "proof") {
    await writeFollowed(store, viewer)
    const bot = { ...RUNNING, ...TODAY }
    await writeBotStatus(store, viewer, bot)
    const begun = BOT_SAMPLE_NOW - 120 * 24 * HOUR
    clock.now = begun
    const started = await sendCommand(tools, {
      kind: "paper_run",
      starts: true,
    })
    if (!started.ok) throw new Error(started.refusal.error)
    clock.now = BOT_SAMPLE_NOW
    const { control } = started.value.reading
    const checksum = ruleChecksum(PAPER_RUN_PLAN.rule)
    return writeBotStatus(store, viewer, {
      ...bot,
      revision: control.revision,
      armedUntil: control.armedUntil,
      note: `Trading the rule ${checksum} on paper money.`,
      rule: { checksum, counted: true },
      strategy: bodyHash(PAPER_RUN_PLAN.rule),
      limits: PAPER_RUN_LIMITS,
      money: null,
      // The size in the rule trades, so there is no stake to follow anything.
      edge: null,
      paperOpenedTs: begun,
      paperRecord: summaryOf(sampleRecord(begun)),
      endedPaperRuns: withEnded(
        [],
        sampleRecord(begun - 130 * 24 * HOUR),
        begun
      ),
      cash: PAPER_RUN.bankroll + 600 * DOLLAR,
      worth: PAPER_RUN.bankroll + 600 * DOLLAR,
      atRisk: 0,
      pnlToday: 45 * DOLLAR,
      pnlTotal: 600 * DOLLAR,
      feesTotal: 95 * DOLLAR,
      drawdown: 120 * DOLLAR,
      openOrders: [],
      positions: [],
    })
  }
  if (scene === "set" || scene === "hours") {
    const isHours = scene === "hours"
    const legs = isHours ? HOURS_LEGS : SET_LEGS
    const positions = isHours ? HOURS_POSITIONS : []
    const now = isHours ? HOURS_NOW : BOT_SAMPLE_NOW
    // A bot that can trade several strategies was there first: the page asks before it assigns them.
    const newest = { ...RUNNING, ...TODAY }
    await writeBotStatus(store, viewer, { ...newest, revision })
    await (isHours ? writeHourlyResults : writeSetupTests)(store, viewer)
    clock.now = RUN_START - 40 * SECOND
    const assigned = await sendCommand(tools, {
      kind: "assign_set",
      legs: isHours ? HOURS_SENT : SET_SENT,
    })
    if (!assigned.ok) throw new Error(assigned.refusal.error)
    clock.now = RUN_START - 20 * SECOND
    const started = await sendCommand(tools, { kind: "arm", forMs: 24 * HOUR })
    if (!started.ok) throw new Error(started.refusal.error)
    clock.now = now
    const { control } = started.value.reading
    const made = legs.reduce((sum, { pnl }) => sum + pnl, 0)
    const atRisk = positions.reduce((sum, { cost }) => sum + cost, 0)
    return writeBotStatus(store, viewer, {
      ...newest,
      heartbeatTs: now - 3 * SECOND,
      revision: control.revision,
      armedUntil: control.armedUntil,
      note: `Trading ${legs.length} strategies on paper money.`,
      legs,
      turns: isHours ? HOURS_TURNS : SET_TURNS,
      // What the two made is what the run made.
      cash: PAPER_SETTINGS.money.bankroll + made - atRisk,
      atRisk,
      pnlToday: made,
      pnlTotal: made,
      feesTotal: legs.reduce((sum, { fees }) => sum + fees, 0),
      drawdown: 1_100_000,
      openOrders: [],
      positions,
    })
  }
  // The owner started the bot for a day just before the run started, with the page's own command.
  clock.now = RUN_START - 20 * SECOND
  const armed = await sendCommand(tools, {
    kind: "arm",
    forMs: 24 * HOUR,
  })
  if (!armed.ok) throw new Error(armed.refusal.error)
  clock.now = BOT_SAMPLE_NOW
  await activityOf(viewer).save(store, { lines: SAMPLE_ACTIVITY })
  const { control } = armed.value.reading
  const status = await writeLog(store, viewer, {
    ...RUNNING,
    revision: control.revision,
    armedUntil: control.armedUntil,
  })
  switch (scene) {
    case "running":
      return writeBotStatus(store, viewer, status)
    case "update":
      await changeBotRelease(store, viewer, sampleRelease)
      return writeBotStatus(store, viewer, status)
    case "silent":
      return writeBotStatus(store, viewer, {
        ...status,
        heartbeatTs: BOT_SAMPLE_NOW - 4 * MINUTE,
      })
    case "broken":
      await changeLine(store, viewer)
      return writeBotStatus(store, viewer, status)
    case "halted": {
      const problem =
        'The saved books have no "peak". The bot does not trade on books it cannot read.'
      return writeBotStatus(store, viewer, {
        ...status,
        state: "halted",
        note: problem,
        problem,
        shift: { ...status.shift, leaseUntil: BOT_SAMPLE_NOW },
      })
    }
    case "lost":
      return writeBotStatus(store, viewer, {
        ...status,
        state: "halted",
        stopReason: "unknown_order",
        note: `It cannot be found out what became of an order on ${LOST.ticker}.`,
        openOrders: [LOST],
      })
  }
}

/** The bot on paper trades its five parts. The one with real money is off, with two parts assigned. */
async function writeTrading(
  store: DocumentStore,
  viewer: BotOwner
): Promise<void> {
  await writeTradingTests(store, viewer)
  await writeWatch(store, viewer)
  const isReal = viewer.side === "real"
  await changeBotControl(store, viewer, RUN_START - 30 * SECOND, () =>
    isReal
      ? REAL_SETTINGS
      : {
          ...PAPER_SETTINGS,
          enabled: true,
          armedTs: RUN_START,
          armedUntil: null,
        }
  )
  await assignSet(
    store,
    viewer,
    RUN_START - 20 * SECOND,
    tradingLegs(viewer.side ?? "paper")
  )
  const { revision } = (await readBotControl(store, viewer)).control
  const newest = { ...TODAY, revision }
  if (isReal) return writeBotStatus(store, viewer, { ...REAL_OFF, ...newest })
  const atRisk = TRADING_POSITIONS.reduce((sum, { cost }) => sum + cost, 0)
  const made = TRADING_LEGS.reduce((sum, { pnl }) => sum + pnl, 0)
  return writeBotStatus(store, viewer, {
    ...RUNNING,
    ...newest,
    note: `Trading ${TRADING_LEGS.length} strategies on paper money.`,
    armedUntil: null,
    ...{ legs: TRADING_LEGS, turns: TRADING_TURNS },
    ...{ positions: TRADING_POSITIONS, openOrders: [TRADING_ORDER] },
    cash: PAPER_SETTINGS.money.bankroll + made - atRisk,
    worth: PAPER_SETTINGS.money.bankroll + made,
    ...{ atRisk, pnlToday: 7_600_000, pnlTotal: made },
    feesTotal: TRADING_LEGS.reduce((sum, { fees }) => sum + fees, 0),
    drawdown: 21_300_000,
  })
}

/** Backtests, a night's tests and the followed days: what the Strategies page shows. */
async function writeResults(
  store: DocumentStore,
  viewer: Viewer
): Promise<void> {
  await writeScoredRun(store, viewer)
  await writeNightlyTests(store, viewer)
  await writeFollowed(store, viewer)
}

/** The version that did surely better than all others, so it is proposed to a bot that trades another one. */
const BETTER = "learned-odds@10"
/** The version that is new to every test here. */
const UNTESTED = "above-98@2"

/**
 * What every strategy version would have made on each coin. Bitcoin's contracts were
 * followed for 45 days and the other coins' for 14, each coin with numbers of its own:
 * the later a coin stands in the list, the fewer trades it has and the fewer of them won.
 * One version is new, and nothing is known about it yet.
 */
async function writeFollowed(
  store: DocumentStore,
  viewer: Viewer
): Promise<void> {
  const through = BOT_SAMPLE_NOW - HOUR
  const known = STRATEGY_VERSIONS.filter(
    ({ rule, id }) => rule.market === "updown" && id !== UNTESTED
  )
  for (const [place, { series }] of TESTED_SERIES.entries()) {
    const days = place === 0 ? 45 : 14
    await saveStrategies(store, viewer, series, {
      through,
      versions: known.map(({ id, hash }, n) => ({
        hash,
        from: through - days * 24 * HOUR,
        days: sampleDays(
          BOT_SAMPLE_NOW,
          days,
          20 + 10 * n - 4 * place,
          6_000,
          (day) => 12 + 6 * n + (day % 4) - 3 * place + (id === BETTER ? n : 0)
        ),
      })),
    })
  }
}

/** The owner's saved rule, "My patient one": the paper bot's rule with a longer wait. */
const ownRule = (): Rule => ({ ...defaultPlan().rule, cooldown: 120 })

/**
 * What a night's test left on Bitcoin's 15-minute days: scores for one version of
 * the catalog, lower than those of the saved rule, and words for one that could
 * not be tested. The numbers are made up.
 */
async function writeNightlyTests(
  store: DocumentStore,
  viewer: Viewer
): Promise<void> {
  const shard = await saveShard(store, "btc-15m", [
    windowAt(BOT_SAMPLE_NOW - HOUR, 0.5),
  ])
  await publishDataset(
    store,
    {
      id: "btc-15m",
      title: "Bitcoin, 15 minutes",
      kind: "updown",
      stepMs: MINUTE,
      lockedFrom: BOT_SAMPLE_NOW,
      source: "Made up for a test.",
    },
    [shard]
  )
  const about = (hash: string) => ({
    parts: [{ hash, share: 1 }],
    testedTs: BOT_SAMPLE_NOW - 2 * HOUR,
    version: "1",
    scoring: SCORING,
    from: BOT_SAMPLE_NOW - 30 * 24 * HOUR,
    through: BOT_SAMPLE_NOW - HOUR,
  })
  const tested = findVersion("learned-odds@12")
  const untested = findVersion(UNTESTED)
  if (!tested || !untested) throw new Error("The catalog has changed.")
  const start = 100 * DOLLAR
  await updateDocument(store, scoresDocument(viewer, "btc-15m"), () => ({
    strategies: {
      [tested.hash]: {
        ...about(tested.hash),
        days: 30,
        stats: trialStats(90),
        verdict: "could_be_luck" as const,
        account: {
          start,
          end: 120 * DOLLAR,
          days: 30,
          kScores: {
            profit: 31,
            safety: 27,
            days: 90,
            paths: 2_000,
            start,
            low: 40 * DOLLAR,
            middle: 210 * DOLLAR,
            high: 900 * DOLLAR,
            profitable: 0.6,
            dead: 0,
            fall: 0.33,
          },
        },
      },
      [untested.hash]: {
        ...about(untested.hash),
        problem: "This data does not say how large orders were.",
      },
    },
  }))
}

/** The newest backtest of the saved rule in the record of runs, with the money that it made and its K scores. */
async function writeScoredRun(
  store: DocumentStore,
  viewer: Viewer
): Promise<void> {
  const start = 100 * DOLLAR
  const run: RunView = {
    id: "trial-2",
    ts: BOT_SAMPLE_NOW - 5 * HOUR,
    datasetVersion: "1",
    ruleHash: "sample",
    rule: ownRule(),
    reaction: { kind: "bot", delayMs: 250 },
    locked: false,
    from: BOT_SAMPLE_NOW - 30 * 24 * HOUR,
    to: BOT_SAMPLE_NOW,
    end: {
      kind: "result",
      ts: BOT_SAMPLE_NOW - 5 * HOUR,
      stats: trialStats(140),
      verdict: "could_be_luck",
      scoring: SCORING,
      account: {
        start,
        end: 140 * DOLLAR,
        days: 30,
        kScores: {
          profit: 62,
          safety: 48,
          days: 90,
          paths: 2_000,
          start,
          low: 30 * DOLLAR,
          middle: 1_740 * DOLLAR,
          high: 4_000 * DOLLAR,
          profitable: 0.91,
          dead: 0,
          fall: 0.47,
        },
      },
    },
  }
  await store.write(
    recordName(viewer, "sample"),
    JSON.stringify({ runs: [run] })
  )
}

const trialStats = (net: number): BacktestStats => ({
  ...{ trades: 400, markets: 380, days: 30, net, margin: 110, t: 2.4 },
  ...{ winRate: 0.62, avgPaid: 5_900, pnl: net * 40_000 },
  ...{ fees: 4 * DOLLAR, maxDrawdown: 9 * DOLLAR },
  ...{ worstDay: -5 * DOLLAR, bestDay: 6 * DOLLAR },
})

/** A saved rule with two backtests, and a run of each bot: one on a strategy version, one on a rule without a name. */
async function writeStrategyRecords(viewer: Viewer): Promise<Db> {
  const { db } = await openPostgres()
  const every = defaultPlan().rule
  const own = ownRule()
  await saveRule(
    db,
    viewer,
    { id: "sample-rule", name: "My patient one", rule: own },
    BOT_SAMPLE_NOW - 5 * HOUR
  )
  for (const [id, net] of [
    ["trial-1", -90],
    ["trial-2", 140],
  ] as const)
    await recordTrial(db, viewer, {
      id,
      ts: BOT_SAMPLE_NOW - 5 * HOUR + net * MINUTE,
      datasetId: "sample",
      datasetVersion: "1",
      rule: own,
      reaction: { kind: "bot", delayMs: 250 },
      locked: false,
      stats: trialStats(net),
      verdict: net > 0 ? "could_be_luck" : "loses",
    })
  const unnamed = findVersion("learned-odds@4")
  for (const [id, mode, rule] of [
    [SAMPLE_RUN, "paper", every],
    [`m${SAMPLE_RUN}`, "live", { ...(unnamed?.rule ?? every), cooldown: 300 }],
  ] as const)
    await saveBotHistory(db, viewer, {
      run: {
        id,
        mode,
        plan: planFor(rule),
        limits: DEFAULT_LIMITS,
        limitChanges: [],
        startedTs: RUN_START,
        updatedTs: BOT_SAMPLE_NOW,
        endedTs: null,
        stopReason: null,
        pnl: -4_250_000,
        fees: 610_000,
      },
      orders: mode === "paper" ? SAMPLE_ORDERS : [],
      fills: mode === "paper" ? SAMPLE_FILLS : [],
      equity: [],
    })
  await writeFirstResult(db)
  return db
}

const legOf = (id: string, version: string, series: string): PlanLeg => ({
  id,
  rule: findVersion(version)?.rule ?? defaultPlan().rule,
  markets: [{ series, share: 0.5 }],
})
const SAMPLE_SET: PlanLeg[] = [
  legOf("btc", "learned-odds@5", "KXBTC15M"),
  legOf("eth", "learned-odds@2", "KXETH15M"),
]

/** A run of two strategies at once. Each bought once, in the first window of its own coin. */
async function writeSetRecords(viewer: Viewer): Promise<Db> {
  const { db } = await openPostgres()
  await saveBotHistory(db, viewer, {
    run: {
      id: SAMPLE_RUN,
      mode: "paper",
      plan: { kind: "set", legs: SAMPLE_SET },
      limits: DEFAULT_LIMITS,
      limitChanges: [],
      startedTs: RUN_START,
      updatedTs: BOT_SAMPLE_NOW,
      endedTs: null,
      stopReason: null,
      pnl: 4_420_000,
      fees: 180_000,
    },
    orders: [],
    fills: SAMPLE_SET.flatMap(({ id, markets }) =>
      markets.map(({ series }): Fill => {
        const ticker = windowClosing(FIRST, series)
        return {
          id: `paper-fill-${id}`,
          orderId: `paper-${id}`,
          clientId: newClientId(orderPrefix(SAMPLE_RUN, id), ticker, 1),
          ticker,
          book: "bid",
          price: 5_400,
          qty: 500,
          maker: false,
          fee: 90_000,
          ts: FIRST - 11 * MINUTE,
        }
      })
    ),
    equity: [],
  })
  await writeFirstResult(db)
  await writeFirstResult(db, "KXETH15M")
  return db
}

/** One Postgres for every scene with a history: the page only ever reads it. */
async function writeHistory(viewer: Viewer): Promise<Db> {
  const { db } = await openPostgres()
  await saveBotHistory(db, viewer, {
    run: {
      id: SAMPLE_RUN,
      mode: "paper",
      plan: defaultPlan(),
      limits: DEFAULT_LIMITS,
      limitChanges: [
        {
          ts: BOT_SAMPLE_NOW - 10 * MINUTE,
          limits: { ...DEFAULT_LIMITS, maxOpenOrders: 2 },
        },
      ],
      startedTs: RUN_START,
      updatedTs: BOT_SAMPLE_NOW - 3 * SECOND,
      endedTs: null,
      stopReason: null,
      pnl: -4_250_000,
      fees: 610_000,
    },
    orders: SAMPLE_ORDERS,
    fills: SAMPLE_FILLS,
    equity: SAMPLE_EQUITY,
  })
  await writeFirstResult(db)
  return db
}

/** The journal has the result of the first window. The other one is still open. */
async function writeFirstResult(db: Db, series = "KXBTC15M"): Promise<void> {
  await db
    .insert(outcomes)
    .values({
      ticker: windowClosing(FIRST, series),
      eventTicker: "SAMPLE",
      seriesTicker: series,
      kind: "updown",
      openTs: FIRST - 15 * MINUTE,
      closeTs: FIRST,
      floorStrike: 88_400,
      capStrike: null,
      settledAt: 88_431.5,
      result: "yes",
      volume: 1_000,
      settledTs: FIRST + MINUTE,
      recordedTs: FIRST + MINUTE,
    })
    .onConflictDoNothing()
}

interface Kept {
  /** One Postgres for every scene with a history. */
  history?: Promise<Db>
  /** One for each name of the Strategies page's scenes, for both bots: a test deletes a rule. */
  records?: Map<string, Promise<Db>>
  tools: Map<string, Promise<BotTools>>
  /** One storage and one database for all the bots of a scene "many" or "compared", by its name. */
  many?: Map<string, Promise<{ store: DocumentStore; db: Db }>>
}

// On `globalThis`, because a built server keeps pages and routes in bundles of their own.
const shared = globalThis as { ktraderBotSamples?: Kept }
const keptSamples = (): Kept =>
  (shared.ktraderBotSamples ??= { tools: new Map() })

/** Scenes whose bot wrote a history to a database. The others run without one. */
const WITH_HISTORY: readonly BotScene[] = ["running", "silent", "broken"]

/** As many sets of documents as are kept at once. The oldest go first. */
const MOST_KEPT = 200

function recordsOf(name: string, viewer: Viewer): Promise<Db> {
  const known = (keptSamples().records ??= new Map())
  const write = name.startsWith("bot-several")
    ? writeSetRecords
    : name.startsWith("bot-trading")
      ? writeTradingRecords
      : writeStrategyRecords
  const found = known.get(name) ?? write(viewer)
  known.set(name, found)
  return found
}

/** Every bot of the scenes "many" and "compared" asks for the same documents. */
function manyBots(name: string, viewer: Viewer) {
  const known = (keptSamples().many ??= new Map())
  const write = async () => {
    const store = sampleStore()
    const said = {
      paper: { ...RUNNING, ...TODAY },
      real: { ...REAL_OFF, ...TODAY },
    }
    const db = await (name.startsWith("bot-compared")
      ? writeManyBots(store, viewer, said, COMPARED)
      : writeManyBots(store, viewer, said))
    return { store, db }
  }
  const found = known.get(name) ?? write()
  known.set(name, found)
  return found
}

async function build(
  name: string,
  scene: BotScene,
  side: BotSide
): Promise<BotTools> {
  const samples = keptSamples()
  const viewer: BotOwner = { ...(await getViewer()), side }
  const clock = { now: BOT_SAMPLE_NOW }
  if (scene === "failed")
    return {
      ...toolsOn(name, viewer, brokenStore, null, clock),
      openDb: noAnswer,
    }
  if (scene === "many" || scene === "compared") {
    const { store, db } = await manyBots(name, await getViewer())
    return toolsOn(name, viewer, store, db, clock)
  }
  const db = /^bot-(?:strategies|several|trading)/.test(name)
    ? await recordsOf(name, viewer)
    : WITH_HISTORY.includes(scene)
      ? await (samples.history ??= writeHistory(viewer))
      : null
  const store: DocumentStore = isBesideABot(scene)
    ? { ...folderStore(deskFolder(name)), kind: "blob" }
    : sampleStore()
  const tools = toolsOn(name, viewer, store, db, clock)
  await writeScene(scene, tools, clock)
  // The nights test for both bots, and the Strategies page reads that from the one on paper.
  if (name.startsWith("bot-choose") && side === "paper")
    await writeSetupTests(store, viewer)
  return tools
}

/** The stand-in with this name, for one of the two bots. Throws for a name that is not one. */
export function sampleBotTools(name: string, side: BotSide): Promise<BotTools> {
  const [, scene = ""] = /^bot-([a-z]+)(\.[\w-]{1,80})?$/.exec(name) ?? []
  if (!isScene(scene))
    return Promise.reject(new Error(`There is no stand-in called ${name}.`))
  const samples = keptSamples()
  const key = `${side} ${name}`
  const found = samples.tools.get(key)
  if (found) return found
  // File storage that is away is away for both of them, and "trading" has something for each.
  const told =
    ["failed", "trading", "many", "compared"].includes(scene) ||
    sideOfScene(scene) === side
      ? scene
      : "new"
  const built = build(name, told, side)
  samples.tools.set(key, built)
  const [oldest] = samples.tools.keys()
  if (samples.tools.size > MOST_KEPT && oldest !== undefined)
    samples.tools.delete(oldest)
  return built
}
