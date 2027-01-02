/**
 * Many bots at once. `writeManyBots` writes any list of them, such as that of `bot-compared.ts`. The one
 * here is for the scene "many": two with real money that share the capital, each
 * on a contract type of its own, three on paper, and one that was put away. Unlike the other
 * scenes all of them share one file storage and one database, as real ones do. Their trades
 * and tests are such that every verdict comes up: more and fewer trades than the tests
 * expect, better and worse than they promised, sold early and held to the close. Every
 * number is made up.
 */
import {
  type BotStatus,
  type BotStatusDetails,
  DEFAULT_LIMITS,
  type Fill,
  type Order,
  type SignalEntry,
} from "@ktrader/core"
import { addBot, type ListedBot, putAway } from "@ktrader/core/bots/list"
import { newRunId } from "@ktrader/core/bots/run-id"
import { orderPrefix, type PlanLeg } from "@ktrader/core/plan-legs"
import { newClientId } from "@ktrader/core/risk/order-machine"
import { bodyHash, findVersion } from "@ktrader/core/strategy/catalog"
import { CONTRACT, DOLLAR, PRICE_ONE } from "@ktrader/core/units"
import {
  appendSignals,
  assignSet,
  type BotOwner,
  chainSignal,
  changeBotControl,
  changeBotList,
  type DocumentStore,
  NO_SIGNALS,
  ownerOfBot,
  readBotControl,
  saveBotHistory,
  type Viewer,
  writeBotStatus,
} from "@ktrader/db"
import type { Db } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import { formatMarket } from "@ktrader/kalshi/tickers"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"

import { strategyOf } from "../app/bot/plan-set"
import { BOT_SAMPLE_NOW } from "./bot-desk-folder"
import { legOf } from "./bot-set"
import { openPostgres } from "./journal-lab-samples"

const MINUTE = 60_000
const WINDOW = 15 * MINUTE
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** The close of the newest window that has ended. */
const NEWEST = Math.floor(BOT_SAMPLE_NOW / WINDOW) * WINDOW
/** The fee of one contract, in price units. */
const FEE = 100

interface Run {
  hoursAgo: number
  hours: number
  /** Trades in the run. They are spread over it evenly. */
  trades: number
  /** Whether the trade with this place in the run won. Two bots on one market see the result that the first one of `BOTS` has here. */
  won: (trade: number) => boolean
  /** Every how manyth trade was sold before the close. */
  soldEvery?: number
}
export interface Sample {
  bot: Omit<ListedBot, "createdTs" | "archivedTs">
  strategy: string
  series: string
  price: number
  contracts: number
  /** Newest first. The first one goes on while the bot is on. */
  runs: readonly Run[]
  isOn: boolean
}

export const bot = (
  id: string,
  side: ListedBot["side"],
  name: string,
  more: Partial<Pick<ListedBot, "series" | "share" | "version">> = {}
): Sample["bot"] => ({
  ...{ id, side, name, series: null, share: null, version: null },
  ...more,
})

const BOTS: readonly Sample[] = [
  {
    bot: bot("real", "real", "Real money", { share: 10_000 }),
    ...{ strategy: "learned-odds@10", series: "KXBTC15M", isOn: true },
    ...{ price: 7_200, contracts: 12 },
    runs: [
      // Faster than its tests, and better.
      { hoursAgo: 60, hours: 60, trades: 44, won: (n) => n % 6 !== 5 },
      { hoursAgo: 110, hours: 40, trades: 12, won: (n) => n % 2 === 0 },
    ],
  },
  {
    bot: bot("b00001", "real", "Ether", { series: "KXETH15M", share: 4_000 }),
    ...{ strategy: "learned-odds@13", series: "KXETH15M", isOn: true },
    ...{ price: 6_900, contracts: 8 },
    runs: [
      {
        ...{ hoursAgo: 30, hours: 30, trades: 9, soldEvery: 4 },
        won: (n) => n % 3 !== 0,
      },
    ],
  },
  {
    bot: bot("paper", "paper", "Paper"),
    ...{ strategy: "learned-odds@12", series: "KXBTC15M", isOn: true },
    ...{ price: 7_000, contracts: 60 },
    runs: [
      {
        ...{ hoursAgo: 72, hours: 72, trades: 33, soldEvery: 7 },
        won: (n) => n % 5 < 3,
      },
      { hoursAgo: 130, hours: 50, trades: 21, won: (n) => n % 4 !== 3 },
      { hoursAgo: 200, hours: 60, trades: 30, won: (n) => n % 5 !== 0 },
    ],
  },
  {
    bot: bot("b00002", "paper", "Above 98¢ once", { version: "above-98@1" }),
    ...{ strategy: "above-98@1", series: "KXBTC15M", isOn: true },
    ...{ price: 9_800, contracts: 90 },
    runs: [{ hoursAgo: 48, hours: 48, trades: 30, won: (n) => n !== 11 }],
  },
  {
    bot: bot("b00003", "paper", "Solana", { version: "learned-odds@13" }),
    ...{ strategy: "learned-odds@13", series: "KXSOL15M", isOn: false },
    ...{ price: 6_400, contracts: 40 },
    runs: [{ hoursAgo: 90, hours: 20, trades: 6, won: (n) => n % 2 === 0 }],
  },
  {
    bot: bot("b00004", "paper", "First try"),
    ...{ strategy: "learned-odds@10", series: "KXETH15M", isOn: false },
    ...{ price: 6_600, contracts: 30 },
    runs: [{ hoursAgo: 160, hours: 10, trades: 5, won: (n) => n % 3 === 0 }],
  },
]
/** The one that the owner no longer needs. */
const PUT_AWAY = "b00004"

const ruleOf = (version: string) => {
  const found = findVersion(version)
  if (!found) throw new Error(`There is no ${version}.`)
  return found.rule
}

/** What a new bot trades: one strategy on one contract type, with all of its stake. */
const legOn = ({ strategy, series }: Sample): PlanLeg => ({
  ...{ id: "only", rule: ruleOf(strategy) },
  markets: [{ series, share: 1 }],
})

const startedOf = ({ hoursAgo }: Run): number =>
  BOT_SAMPLE_NOW - hoursAgo * HOUR
/** A bot that is on is still on its newest run. */
const endedOf = ({ isOn }: Sample, run: Run, at: number): number | null =>
  isOn && at === 0 ? null : startedOf(run) + run.hours * HOUR
const runIdOf = ({ bot: { id, side } }: Sample, run: Run): string =>
  newRunId(side === "real", startedOf(run), id)

/** Whether each market ended with YES. */
type Results = ReadonlyMap<string, boolean>

/** The trades of a run, oldest first, each in a window of its own. */
function tradesOf(sample: Sample, run: Run, results: Results) {
  const { series, price, contracts } = sample
  const runId = runIdOf(sample, run)
  const every = Math.floor((run.hours * 4) / run.trades)
  const last =
    run.hours === run.hoursAgo
      ? NEWEST
      : Math.floor((startedOf(run) + run.hours * HOUR) / WINDOW) * WINDOW
  return Array.from({ length: run.trades }, (_, n) => {
    const closeTs = last - (run.trades - 1 - n) * every * WINDOW
    const ticker = formatMarket({ series, closeTs, strike: { kind: "updown" } })
    const clientId = newClientId(orderPrefix(runId, "only"), ticker, n)
    const qty = contracts * CONTRACT
    const ts = closeTs - (4 + (n % 6)) * MINUTE
    const paid = Math.min(price + 100 * (n % 5), 9_900)
    const isSold =
      run.soldEvery !== undefined && n % run.soldEvery === run.soldEvery - 1
    const isWon = results.get(ticker) ?? run.won(n)
    const buy: Fill = {
      ...{ id: `${clientId}-buy`, orderId: `${clientId}-1`, clientId, ticker },
      ...{ book: "bid", price: paid, qty, maker: false, fee: FEE * qty, ts },
    }
    const saleId = newClientId(orderPrefix(runId, "only"), ticker, 1_000 + n)
    const sale: Fill = {
      ...{ ...buy, id: `${saleId}-sell`, orderId: `${saleId}-1` },
      ...{ clientId: saleId, book: "ask" },
      price: isWon ? Math.min(paid + 900, 9_950) : paid - 1_400,
      ts: ts + 2 * MINUTE,
    }
    return { closeTs, ticker, buy, sale: isSold ? sale : null, isWon }
  })
}
type Trade = ReturnType<typeof tradesOf>[number]

/** The first bot of the list that traded a market says how it ended. */
function resultsOf(bots: readonly Sample[]): Results {
  const results = new Map<string, boolean>()
  for (const sample of bots)
    for (const run of sample.runs)
      for (const { ticker, isWon } of tradesOf(sample, run, results))
        results.set(ticker, isWon)
  return results
}

const orderOf = (
  { clientId, orderId, ticker, book, price, qty, fee, ts }: Fill,
  reduceOnly: boolean
): Order => ({
  ...{ clientId, orderId, ticker, book, price, qty, tif: "ioc" },
  ...{ postOnly: false, reduceOnly, expiresTs: ts + 5_000 },
  ...{ status: "filled", filledQty: qty, avgPrice: price, fees: fee },
  ...{ error: null, createdTs: ts - 400, updatedTs: ts },
  reason: reduceOnly ? "The edge is gone" : "The odds beat the price",
})

const feesOf = ({ buy, sale }: Trade): number => buy.fee + (sale?.fee ?? 0)
const madeOf = (trade: Trade): number => {
  const { buy, sale, isWon } = trade
  const end = sale?.price ?? (isWon ? PRICE_ONE : 0)
  return (end - buy.price) * buy.qty - feesOf(trade)
}
const sum = (numbers: readonly number[]): number =>
  numbers.reduce((all, one) => all + one, 0)

async function writeRuns(
  db: Db,
  viewer: Viewer,
  bots: readonly Sample[],
  results: Results
): Promise<void> {
  const ended = new Map<
    string,
    { closeTs: number; series: string; result: "yes" | "no" }
  >()
  for (const sample of bots)
    for (const [at, run] of sample.runs.entries()) {
      const trades = tradesOf(sample, run, results)
      const endedTs = endedOf(sample, run, at)
      for (const { ticker, closeTs, isWon } of trades)
        ended.set(ticker, {
          ...{ closeTs, series: sample.series },
          result: isWon ? "yes" : "no",
        })
      await saveBotHistory(db, viewer, {
        run: {
          id: runIdOf(sample, run),
          mode: sample.bot.side === "real" ? "live" : "paper",
          plan: { kind: "set", legs: [legOn(sample)] },
          ...{ limits: DEFAULT_LIMITS, limitChanges: [] },
          startedTs: startedOf(run),
          updatedTs: endedTs ?? BOT_SAMPLE_NOW,
          ...{
            endedTs,
            stopReason: endedTs === null ? null : "stopped_by_owner",
          },
          pnl: sum(trades.map(madeOf)),
          fees: sum(trades.map(feesOf)),
        },
        orders: trades.flatMap(({ buy, sale }) => [
          orderOf(buy, false),
          ...(sale ? [orderOf(sale, true)] : []),
        ]),
        fills: trades.flatMap(({ buy, sale }) => (sale ? [buy, sale] : [buy])),
        equity: [],
      })
    }
  await db.insert(outcomes).values(
    Array.from(ended, ([ticker, { closeTs, series, result }]) => ({
      ...{ ticker, eventTicker: "SAMPLE", seriesTicker: series },
      ...{ kind: "updown" as const, openTs: closeTs - WINDOW, closeTs },
      ...{ floorStrike: 88_400, capStrike: null, settledAt: 88_431.5 },
      ...{ result, volume: 1_000, settledTs: closeTs + MINUTE },
      recordedTs: closeTs + MINUTE,
    }))
  )
}

/** Eight in ten won at 70 cents on every coin, a trade every two hours. */
async function writeTests(
  store: DocumentStore,
  viewer: Viewer,
  bots: readonly Sample[]
): Promise<void> {
  const through = BOT_SAMPLE_NOW - HOUR
  for (const series of new Set(bots.map((one) => one.series))) {
    const versions = new Set(
      bots.flatMap((one) => (one.series === series ? [one.strategy] : []))
    )
    await saveStrategies(store, viewer, series, {
      through,
      versions: Array.from(versions, (version) => ({
        hash: bodyHash(ruleOf(version)),
        from: through - 60 * DAY,
        days: version.startsWith("above-98")
          ? sampleDays(
              BOT_SAMPLE_NOW,
              60,
              20,
              9_750,
              (day) => 20 - (day % 3 === 0 ? 1 : 0)
            )
          : sampleDays(BOT_SAMPLE_NOW, 60, 12, 7_000, (day) => 8 + (day % 3)),
      })),
    })
  }
}

/** The log of a bot's newest run: what it thought of each contract that it bought. */
const signalsOf = (
  runId: string,
  trades: readonly Trade[],
  worth: number
): SignalEntry[] =>
  trades.reduce<SignalEntry[]>((lines, { buy, closeTs }, n) => {
    const { ts, ticker, clientId, price, qty } = buy
    const odds = Math.min((price + 350 + 150 * (n % 4)) / PRICE_ONE, 0.998)
    const before = lines.at(-1)
    return [
      ...lines,
      chainSignal(
        before ? { seq: before.seq, hash: before.hash } : NO_SIGNALS,
        {
          ...{ kind: "signal", ts: ts - 800, runId, leg: "only" },
          ...{ ticker, closeTs, side: "yes", reason: "", book: null },
          ...{ model: odds, blended: odds, index: null, refused: null },
          quote: {
            ...{ ts: ts - 1_000, bid: price - 100, bidQty: 9_000 },
            ...{ ask: price, askQty: 9_000 },
          },
          order: { clientId, book: "bid", price, qty, expiresTs: null },
          worth,
        }
      ),
    ]
  }, [])

/** What the turns of a run came to: an order for each trade, three that nobody filled, and two that a limit held back. */
const countsOf = (
  run: Run,
  trades: number
): NonNullable<BotStatusDetails["counts"]> => {
  const tally = {
    ...{ fair: run.hours * 60 - trades, bought: trades, limit: 2 },
    ...{ ordered: trades + 3, filled: trades, unfilled: 3, markets: trades },
  }
  return {
    ...{ sinceTs: startedOf(run), windows: [] },
    ...{ today: {}, day: {}, run: tally },
  }
}

type Said = BotStatus & BotStatusDetails

async function writeBot(
  store: DocumentStore,
  viewer: Viewer,
  sample: Sample,
  said: Said,
  results: Results
): Promise<void> {
  const { bot, series, strategy, isOn, runs } = sample
  const owner: BotOwner = ownerOfBot(viewer, bot)
  const [run] = runs
  if (!run) return
  const startTs = startedOf(run)
  await changeBotControl(store, owner, startTs - MINUTE, () => ({
    ...(said.money ? { money: said.money } : {}),
    ...{ limits: said.limits, enabled: isOn, armedTs: startTs },
    armedUntil: null,
  }))
  await assignSet(store, owner, startTs - 1_000, [legOn(sample)])
  const { revision } = (await readBotControl(store, owner)).control
  const trades = tradesOf(sample, run, results)
  const made = sum(trades.map(madeOf))
  const fees = sum(trades.map(feesOf))
  const isReal = bot.side === "real"
  const part = bot.id === "real" ? 6_000 : 4_000
  const all = 640 * DOLLAR
  const money = isReal ? (all * part) / 10_000 : 1_000 * DOLLAR + made
  const signals = signalsOf(runIdOf(sample, run), trades, money)
  await appendSignals(store, owner, signals)
  const last = signals.at(-1)
  await writeBotStatus(store, owner, {
    ...said,
    ...{ revision, listed: true, armedUntil: null },
    ...{ positions: [], openOrders: [], atRisk: 0 },
    ...(isOn
      ? { state: "running", runId: runIdOf(sample, run), note: "Trading." }
      : { state: "off", runId: null, note: "The bot is switched off." }),
    // The books of a bot with real money hold its part of the account.
    ...(isReal && { capital: { all, of: part, whole: 10_000 } }),
    ...{ cash: money, worth: money },
    ...{ pnlToday: madeOf(trades.at(-1) as Trade), pnlTotal: made },
    ...(isOn && { pnlRun: made, counts: countsOf(run, trades.length) }),
    feesTotal: fees,
    signals: last ? { seq: last.seq, hash: last.hash } : NO_SIGNALS,
    strategy: bodyHash(ruleOf(strategy)),
    ...(isOn && {
      legs: [
        legOf(
          {
            ...{ id: "only", strategy: strategyOf(ruleOf(strategy)) },
            markets: [{ series, share: 1 }],
          },
          fees,
          trades.map((trade) => ({
            ...{ ts: trade.closeTs, orders: 1, qty: trade.buy.qty },
            ...{ expected: 300 * trade.buy.qty, made: madeOf(trade) },
          }))
        ),
      ],
    }),
  })
}

/**
 * @param said What a bot of each kind says of itself when it is a bot of today.
 * @param bots What the bots of the list did, and which of them was put away.
 */
export async function writeManyBots(
  store: DocumentStore,
  viewer: Viewer,
  said: Record<ListedBot["side"], Said>,
  { bots, away }: { bots: readonly Sample[]; away: string } = {
    bots: BOTS,
    away: PUT_AWAY,
  }
): Promise<Db> {
  const results = resultsOf(bots)
  const { db } = await openPostgres()
  await changeBotList(store, viewer, (list) =>
    putAway(
      bots
        .filter(({ bot: { id } }) => id !== "real" && id !== "paper")
        .reduce(
          (all, { bot }) =>
            addBot(all, { ...bot, createdTs: BOT_SAMPLE_NOW - 9 * DAY }),
          list
        ),
      away,
      BOT_SAMPLE_NOW - 5 * DAY
    )
  )
  await writeTests(store, viewer, bots)
  await writeRuns(db, viewer, bots, results)
  for (const sample of bots)
    await writeBot(store, viewer, sample, said[sample.bot.side], results)
  return db
}
