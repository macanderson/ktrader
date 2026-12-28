/**
 * The whole simulator on a bad line: a rule, the limits and the books against an
 * exchange whose answers come late, twice, out of order or never.
 *
 * Every seed is one made-up day: two contracts that live for two minutes, with
 * thin books, so that orders fill in parts. One rule trades them the way the bot
 * does. One day in three ends at midnight in New York, where one trading day turns
 * into the next. Whatever the line does, five promises have to hold:
 *
 * 1. Nothing uses anything newer than its own time.
 * 2. No fill is better than the true price.
 * 3. Cash, fees and positions add up to the millionth of a dollar.
 * 4. No limit is passed.
 * 5. An order whose answer is lost counts as open until it is proven not to be.
 *
 * The bot in here keeps the rules of the order machine. A fill goes into the
 * account and the ledger together. News about an order waits for its fills. A
 * result is booked once every order of its market is over. The limits see the
 * orders as the ledger lists them.
 *
 * Which day a profit falls on depends on the order in which the fills of a market
 * come in. So the days are compared to the exchange's on the days when they came
 * in the order they happened. The totals are compared always.
 *
 * A few hundred seeds run with every check. `SIM_SEEDS=5000` runs more.
 */
import { describe, expect, it } from "vitest"

import type { MarketView } from "../engine"
import type { Book, BookLevel, MarketSpec, Print, Side } from "../market"
import type { Fill, Order, OrderRequest, RiskLimits } from "../orders"
import {
  drawdown,
  feeOnFill,
  flatPosition,
  marketRisk,
  openAccount,
  openPositions,
  pnlOnDay,
  recordFill,
  recordResult,
  STANDARD_FEES,
  totalPnl,
  totalRisk,
} from "../risk/account"
import type { Account } from "../risk/account"
import { checkOrder, lossStop } from "../risk/limits"
import type { OrderContext } from "../risk/limits"
import {
  canSettle,
  commandsOf,
  endOrder,
  noteFill,
  noteOrder,
  openOrders,
  ordersToRenew,
  recoverLedger,
  startOrder,
} from "../risk/order-machine"
import type { OrderLedger } from "../risk/order-machine"
import type { Rule } from "../rule"
import { parseRule } from "../rules/schema"
import type { LiveEvent } from "../stream"
import { createRandom } from "../testing/random"
import type { Random } from "../testing/random"
import { newYorkDay } from "../time"
import { CONTRACT, DOLLAR, PRICE_ONE } from "../units"
import { createPaperExchange } from "./paper-exchange"
import type { PaperEvent } from "./paper-exchange"
import { NEW_RULE_STATE, stepRule } from "./rule-engine"
import type { RuleState } from "./rule-engine"
import { market, OPEN, ruleWith } from "./testing"
import {
  createUnreliableExchange,
  NO_FAULTS,
  STALE_LISTS_MS,
} from "./unreliable-exchange"
import type { Faults, Lists, News } from "./unreliable-exchange"

/** Vitest runs in Node, which this package knows nothing about otherwise. */
declare const process: { env: Record<string, string | undefined> }

const SEEDS = Number(process.env.SIM_SEEDS ?? 300)
if (!Number.isInteger(SEEDS) || SEEDS < 1)
  throw new Error("SIM_SEEDS has to be a whole number of seeds, 1 or more.")

const TICK_MS = 500
const LIFE_MS = 120_000
/** The start of December 29 in New York. */
const MIDNIGHT = Date.UTC(2026, 11, 29, 5)
const TICKERS = ["TEST-1", "TEST-2"] as const
const CASH = 100 * DOLLAR
/** How long the bot waits for the answer to an order before it calls it lost. */
const ANSWER_MS = 2_000
/** How long an order can take to get to the exchange, at most. */
const TRIP_MS = 1_000
/**
 * How long after the last moment an order could trade its absence from the lists
 * counts as proof. The lists here are a second old at most.
 */
const PROOF_MS = 2 * STALE_LISTS_MS
/** How often the bot reads the lists when nothing is in doubt. */
const LISTS_MS = 2_000

/** What goes wrong in a run. */
interface Trouble {
  line: Faults
  /** How often the bot dies at the end of a look. */
  restart: number
  /** How often it dies between saving an order and sending it. */
  crash: number
}

/** Every bad day is bad in its own way. Some are a little off, some are a mess. */
function badDay(random: Random): Trouble {
  const upTo = (most: number): number => random.uniform() * most
  return {
    line: {
      reject: upTo(0.15),
      loseRequest: upTo(0.1),
      loseNews: upTo(0.3),
      repeatNews: upTo(0.3),
      lateNews: upTo(0.3),
      failLists: upTo(0.7),
    },
    restart: upTo(0.01),
    crash: upTo(0.03),
  }
}
const GOOD_DAY: Trouble = { line: NO_FAULTS, restart: 0, crash: 0 }

function must(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(what)
}

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0)

/* The market */

interface Moment {
  now: number
  events: LiveEvent[]
}

/** One day in three ends at midnight in New York. The others are over long before. */
const opensOn = (seed: number): number =>
  seed % 3 === 0 ? MIDNIGHT - LIFE_MS : OPEN

/** Two minutes of two thin markets, their close, and their results some seconds later. */
function feedOf(seed: number, opens = opensOn(seed)): Moment[] {
  const random = createRandom(seed)
  const pick = (limit: number): number => Math.floor(random.uniform() * limit)
  const chance = (p: number): boolean => random.uniform() < p
  const closes = opens + LIFE_MS
  const specs = TICKERS.map((ticker) =>
    market({ ticker, openTs: opens, closeTs: closes })
  )
  const middle = new Map<string, number>(
    TICKERS.map((ticker) => [ticker, 30 + pick(41)])
  )
  const quietUntil = new Map<string, number>()
  const hello = (now: number): LiveEvent => ({
    type: "hello",
    mode: "socket",
    now,
    lifetimeMs: LIFE_MS,
  })
  let index = 50_000
  let prints = 0
  /** Trades that the stream will report a second time. */
  let again: Print[] = []

  const first = opens + TICK_MS
  const moments: Moment[] = [
    { now: first, events: [hello(first), { type: "markets", markets: specs }] },
  ]
  for (let now = first + TICK_MS; now < closes; now += TICK_MS) {
    const events: LiveEvent[] = []
    // A new connection: every picture from before it is out of date.
    if (chance(0.004)) events.push(hello(now))
    if (again.length > 0) events.push({ type: "prints", prints: again })
    again = []
    index *= 1 + (pick(11) - 5) / 20_000
    events.push({
      type: "index",
      tick: { ts: now, value: index, source: "estimate" },
    })
    for (const ticker of TICKERS) {
      // Now and then a market says nothing for some seconds.
      if (chance(0.01)) quietUntil.set(ticker, now + (2 + pick(8)) * TICK_MS)
      if ((quietUntil.get(ticker) ?? 0) > now) continue
      const before = middle.get(ticker) ?? 50
      const cents = Math.min(92, Math.max(8, before + pick(5) - 2))
      middle.set(ticker, cents)
      const side = (way: 1 | -1): BookLevel[] =>
        Array.from({ length: pick(4) }, (_, n) => ({
          price: (cents + way * (1 + n)) * 100,
          // From a quarter of a contract to fifteen: less than most orders want.
          qty: 25 * (1 + pick(60)),
        }))
      if (chance(0.85)) {
        const book: Book = {
          ticker,
          ts: now - pick(200),
          bids: side(-1),
          asks: side(1),
        }
        events.push({ type: "book", book })
      }
      if (chance(0.5)) {
        const print: Print = {
          id: `print-${seed}-${++prints}`,
          ticker,
          // Trades are reported up to half a second late.
          ts: now - pick(600),
          price: (cents + pick(5) - 2) * 100,
          qty: 25 * (1 + pick(120)),
          taker: chance(0.5) ? "yes" : "no",
          block: chance(0.02),
        }
        events.push({ type: "prints", prints: [print] })
        // Now and then the stream says the same thing twice.
        if (chance(0.1)) again.push(print)
      }
    }
    moments.push({ now, events })
  }
  // The markets close, and nobody knows the results yet. News about the last orders is still on its way.
  const closed = specs.map((spec): MarketSpec => ({
    ...spec,
    status: "closed",
  }))
  const settled = closed.map((spec): MarketSpec => ({
    ...spec,
    status: "settled",
    result: chance(0.5) ? "yes" : "no",
    settledAt: index,
  }))
  // Most of the time the results come with the close, before the last news is in.
  const settles = closes + (chance(0.75) ? 0 : (1 + pick(16)) * TICK_MS)
  for (let now = closes; now <= settles + 8 * TICK_MS; now += TICK_MS) {
    const markets = now === settles ? settled : now === closes ? closed : null
    const tick: LiveEvent = {
      type: "index",
      tick: { ts: now, value: index, source: "estimate" },
    }
    moments.push({
      now,
      events: markets ? [{ type: "markets", markets }, tick] : [tick],
    })
  }
  return moments
}

/** A rule that trades often, in one of the ways a rule can. */
function ruleOf(pick: (limit: number) => number): Rule {
  const waits = pick(2) === 0
  const stance = pick(2) === 0 ? "follow" : "fade"
  const moves = pick(3) === 0
  const sides = ["yes", "no", "both"] as const
  /** The rule buys until this many seconds before the close. */
  const least = 2 + pick(25)
  const rule = ruleWith({
    entry: moves
      ? { kind: "price_move", move: 1 + pick(2), seconds: 3 + pick(8), stance }
      : { kind: "always", side: sides[pick(waits ? 3 : 2)] ?? "yes" },
    filters: { secondsLeft: { min: least, max: 900 }, maxSpread: 10 },
    order: waits
      ? {
          kind: "wait",
          offset: pick(2),
          cancelAfter: 3 + pick(15),
          cancelOnMove: pick(2) === 0 ? null : 1 + pick(5),
        }
      : { kind: "take", maxSlippage: pick(3) },
    exit: {
      target: pick(3) === 0 ? null : 1 + pick(3),
      targetStyle: pick(2) === 0 ? "wait" : "take",
      stop: pick(3) === 0 ? null : 1 + pick(3),
      after: pick(2) === 0 ? null : 3 + pick(20),
      beforeClose: pick(3) === 0 ? null : 1 + pick(Math.min(least - 1, 3)),
      onReversal: moves && pick(2) === 0,
    },
    size: { kind: "contracts", contracts: 1 + pick(9) },
    maxEntries: 100,
    cooldown: pick(3),
  })
  const parsed = parseRule(rule)
  if (!parsed.ok) throw new Error(parsed.problems[0]?.message)
  return rule
}

/** Limits tight enough to be in the way, each in its turn. */
const limitsOf = (pick: (limit: number) => number): RiskLimits => ({
  maxOrderContracts: 3 + pick(8),
  maxMarketLoss: (2 + pick(6)) * DOLLAR,
  maxOpenLoss: (3 + pick(8)) * DOLLAR,
  maxDailyLoss: (2 + pick(10)) * DOLLAR,
  maxTotalLoss: (2 + pick(10)) * DOLLAR,
  maxDrawdown: (1 + pick(10)) * DOLLAR,
  maxOrdersPerMinute: 6 + pick(30),
  maxOpenOrders: 2 + pick(6),
  maxQuoteAgeMs: 1_000 + pick(2_000),
  minSecondsToClose: pick(12),
})

/* One run */

/** What the bot keeps on disk. A crash loses everything else. */
interface Saved {
  rules: Record<string, RuleState>
  ledger: OrderLedger
  account: Account
  /** Results that wait for the last order of their market, with the time they were heard. */
  results: Record<string, { result: Side; ts: number }>
}

/** What happened in a run, to show that the checks had something to check. */
const newTally = () => ({
  sent: 0,
  takerFills: 0,
  makerFills: 0,
  partFilled: 0,
  turnedDown: 0,
  lost: 0,
  foundAgain: 0,
  givenUp: 0,
  frozen: 0,
  closedInDoubt: 0,
  canceled: 0,
  renewed: 0,
  repeated: 0,
  outOfOrder: 0,
  heldBack: 0,
  resultsHeld: 0,
  exactMidnights: 0,
  restarts: 0,
  failedLists: 0,
})
type Tally = ReturnType<typeof newTally>

/**
 * The least that 300 bad days have to see of each, at about half of what they do see.
 * Whatever can go wrong has to go wrong often enough for the checks to mean something.
 */
const LEAST: Tally = {
  sent: 2_000,
  takerFills: 1_000,
  makerFills: 400,
  partFilled: 60,
  turnedDown: 200,
  lost: 200,
  foundAgain: 250,
  givenUp: 150,
  frozen: 1_000,
  closedInDoubt: 80,
  canceled: 400,
  renewed: 250,
  repeated: 300,
  outOfOrder: 400,
  heldBack: 300,
  resultsHeld: 5,
  exactMidnights: 30,
  restarts: 200,
  failedLists: 5_000,
}

interface Outcome {
  tally: Tally
  /** Why the limits said no, with the numbers taken out. */
  refusals: ReadonlySet<string>
  /** Everything that really happened at the exchange. */
  happened: readonly PaperEvent[]
  /** Every order that left, with the time it did. */
  sent: readonly { ts: number; request: OrderRequest }[]
  /** What the bot had on disk after its look at the moment that was asked for, as text. */
  disk: string | null
}

/** The last moment at which an order can still trade. */
const lastChance = ({ expiresTs, createdTs }: Order): number =>
  expiresTs ?? createdTs + TRIP_MS

function run(
  seed: number,
  feed: readonly Moment[],
  isBad: boolean,
  diskAt: number | null
): Outcome {
  const random = createRandom(seed + 1_000_003)
  const pick = (limit: number): number => Math.floor(random.uniform() * limit)
  const chance = (p: number): boolean => random.uniform() < p
  const trouble = isBad ? badDay(random) : GOOD_DAY
  const rule = ruleOf(pick)
  const limits = limitsOf(pick)
  const delayMs = pick(TRIP_MS - 100)
  const paper = createPaperExchange({ account: openAccount(CASH), delayMs })
  const exchange = createUnreliableExchange(
    paper,
    trouble.line,
    createRandom(seed + 2_000_003)
  )
  const tally = newTally()
  const refusals = new Set<string>()
  const sent: { ts: number; request: OrderRequest }[] = []
  let disk: string | null = null

  /* What is true, kept by the test itself */

  const requests = new Map<string, { ts: number; request: OrderRequest }>()
  /** The book that the exchange knows, with the time it heard of it. Null after a new connection. */
  const pictures = new Map<string, { at: number; book: Book | null }[]>()
  const printed = new Map<string, { at: number; prints: Print[] }>()
  const heard = new Set<string>()
  /** Contracts taken from each price for as long as it is shown. */
  const took = new Map<string, number>()
  const arrived = new Map<string, number>()
  const filled = new Map<string, number>()
  /** Until when each order waits, as the exchange has it. */
  const expiries = new Map<string, number | null>()
  const closes = new Map<string, number>()
  /** The exchange's account, worked out again from its own fills. */
  let replica = openAccount(CASH)
  let judged = 0
  let lastEventTs = -Infinity

  function hearTruth(event: LiveEvent, now: number): void {
    const show = (ticker: string, book: Book | null): void => {
      pictures.set(ticker, [
        ...(pictures.get(ticker) ?? []).slice(-1),
        { at: now, book },
      ])
      for (const key of took.keys()) {
        const [at, side, price] = key.split("|")
        if (at !== ticker) continue
        const levels = side === "bid" ? book?.bids : book?.asks
        if (!levels?.some((level) => String(level.price) === price))
          took.delete(key)
      }
    }
    if (event.type === "hello") for (const ticker of TICKERS) show(ticker, null)
    if (event.type === "book") show(event.book.ticker, event.book)
    if (event.type === "prints") {
      // A trade that is reported twice still happened once.
      const fresh = event.prints.filter(({ id }) => !heard.has(id))
      for (const { id } of fresh) heard.add(id)
      for (const ticker of TICKERS)
        printed.set(ticker, {
          at: now,
          prints: fresh.filter((print) => print.ticker === ticker),
        })
    }
    if (event.type === "markets")
      for (const { ticker, closeTs } of event.markets)
        closes.set(ticker, closeTs)
  }

  /** The exchange deals with everything that came before a result, and only then with the result. */
  function settleTruth(event: LiveEvent, now: number): void {
    if (event.type !== "markets") return
    for (const { ticker, result } of event.markets)
      if (result) replica = recordResult(replica, ticker, result, now)
  }

  /** Promises 1 and 2: every trade has a cause that is not newer than itself, at a price the market really had. */
  function judgeFill(fill: Fill, now: number): void {
    const { clientId, ticker, book, price, qty, ts } = fill
    const sentAs = requests.get(clientId)
    must(sentAs !== undefined, `Nobody sent ${clientId}.`)
    const { request } = sentAs
    must(book === request.book && ticker === request.ticker, "another order")
    must(Number.isSafeInteger(qty) && qty > 0, "a fill of no size")
    must(ts >= sentAs.ts + delayMs, "a fill before the order could be there")
    must(ts <= now, "a fill from the future")
    must(ts < (closes.get(ticker) ?? 0), "a fill after the close")
    const expiresTs = expiries.get(clientId) ?? request.expiresTs
    must(expiresTs === null || ts < expiresTs, "a fill of an expired order")
    const total = (filled.get(clientId) ?? 0) + qty
    must(total <= request.qty, "more filled than was ordered")
    filled.set(clientId, total)
    const liquidity = fill.maker ? "maker" : "taker"
    const fee = feeOnFill(book, price, qty, STANDARD_FEES, liquidity)
    must(fill.fee === fee, "a fee that is not the one Kalshi takes")
    const isBid = book === "bid"
    must(
      isBid ? price <= request.price : price >= request.price,
      "a fill beyond the limit of the order"
    )

    const picture = (pictures.get(ticker) ?? []).findLast(({ at }) => at <= ts)
    const others = (isBid ? picture?.book?.asks : picture?.book?.bids) ?? []
    const isMet = (level: BookLevel): boolean =>
      isBid ? level.price <= request.price : level.price >= request.price
    if (!fill.maker) {
      tally.takerFills++
      const [best] = others
      const level = others.find((one) => one.price === price)
      must(best !== undefined && level !== undefined, "a price nobody offered")
      must(
        isBid ? price >= best.price : price <= best.price,
        "a fill better than the best price on offer"
      )
      const key = [ticker, isBid ? "ask" : "bid", price].join("|")
      const all = (took.get(key) ?? 0) + qty
      must(all <= level.qty, "more contracts than were on offer")
      took.set(key, all)
    } else {
      tally.makerFills++
      must(price === request.price, "a waiting order at another price")
      const live = arrived.get(clientId)
      must(live !== undefined && live <= ts, "a fill before the order waited")
      // Somebody has to have traded through it, or offered through it, at that very moment.
      const trades = printed.get(ticker)
      const through = (trades?.at === ts ? trades.prints : []).filter(
        (print) =>
          !print.block &&
          print.ts > live &&
          print.ts <= ts &&
          (isBid
            ? print.taker === "no" && print.price <= price
            : print.taker === "yes" && print.price >= price)
      )
      const crossing = picture?.at === ts ? others.filter(isMet) : []
      const offered =
        sum(through.map((print) => print.qty)) +
        sum(crossing.map((level) => level.qty))
      must(qty <= offered, "a waiting order that nobody traded with")
    }

    const before = replica.positions[ticker]?.qty ?? 0
    replica = recordFill(replica, fill)
    const after = replica.positions[ticker]?.qty ?? 0
    if (request.reduceOnly)
      must(
        Math.abs(after) < Math.abs(before) && after * before >= 0,
        "an order to close that opened"
      )
  }

  function judgeTruth(now: number): void {
    for (; judged < exchange.happened.length; judged++) {
      const event = exchange.happened[judged]
      if (!event) continue
      must(event.ts >= lastEventTs, "time ran backwards at the exchange")
      must(event.ts <= now, "the exchange is ahead of its time")
      lastEventTs = event.ts
      if (event.type === "fill") judgeFill(event.fill, now)
      if (event.type === "order" && event.order.orderId !== null) {
        const { clientId, filledQty, qty } = event.order
        if (!arrived.has(clientId)) arrived.set(clientId, event.ts)
        expiries.set(clientId, event.order.expiresTs)
        must(
          filledQty === (filled.get(clientId) ?? 0),
          "an order that miscounts"
        )
        must(filledQty <= qty, "an order filled beyond its size")
      }
    }
  }

  /* The bot */

  let saved: Saved = {
    rules: {},
    ledger: {},
    account: openAccount(CASH),
    results: {},
  }
  /** News about orders that has to wait until its fills are in the account. */
  let held: Order[] = []
  /** The newest fill of each market that is in the account. This is the test's own note, not the bot's. */
  const lastBooked = new Map<string, [ts: number, id: number]>()
  let hasOutOfOrderDays = false
  /** Lists in a row, read after its last chance, that did not show an order in doubt. */
  const unseen = new Map<string, number>()
  let nextLists = 0
  let lastNewsTs = -Infinity
  let specs = new Map<string, MarketSpec>()
  const quotes = new Map<string, Book>()
  const middles = new Map<string, { ts: number; mid: number }[]>()
  const indexes: { ts: number; value: number }[] = []

  function see(event: LiveEvent, now: number): void {
    switch (event.type) {
      case "hello":
        return quotes.clear()
      case "markets":
        specs = new Map(event.markets.map((spec) => [spec.ticker, spec]))
        for (const { ticker, result } of event.markets)
          if (
            result &&
            !saved.results[ticker] &&
            !saved.account.results[ticker]
          )
            saved.results = { ...saved.results, [ticker]: { result, ts: now } }
        return
      case "book": {
        const { ticker, bids, asks } = event.book
        quotes.set(ticker, event.book)
        const [bid, ask] = [bids[0], asks[0]]
        if (bid && ask) {
          const history = middles.get(ticker) ?? []
          history.push({ ts: now, mid: (bid.price + ask.price) / 2 })
          middles.set(ticker, history)
        }
        return
      }
      case "index":
        indexes.push({ ts: now, value: event.tick.value })
        return
      case "quotes":
      case "prints":
      case "health":
      case "bye":
        return
    }
  }

  /** False when the trade was in the account already. */
  function book(fill: Fill): boolean {
    const account = recordFill(saved.account, fill)
    if (account === saved.account) return false
    const { ticker } = fill
    must(
      !saved.account.results[ticker],
      "a fill after the result of its market"
    )
    // Fills of one market that come in another order than they happened can move profit
    // from one day to the next. The paper exchange numbers them: "paper-7".
    const at: [ts: number, id: number] = [fill.ts, Number(fill.id.slice(6))]
    const last = lastBooked.get(ticker)
    if (last && (at[0] - last[0] || at[1] - last[1]) < 0)
      hasOutOfOrderDays = true
    else lastBooked.set(ticker, at)
    saved.account = account
    saved.ledger = noteFill(saved.ledger, fill)
    return true
  }

  function note(order: Order): void {
    const before = saved.ledger[order.clientId]?.order.status
    saved.ledger = noteOrder(saved.ledger, order)
    const after = saved.ledger[order.clientId]?.order.status
    if (before === "unknown" && after !== "unknown") {
      unseen.delete(order.clientId)
      tally.foundAgain++
    }
  }

  /** An order may only change once all of its fills are in the account. */
  function settleOrders(now: number): void {
    const waiting = held.length
    held = held.filter((order) => {
      const booked = saved.ledger[order.clientId]?.booked ?? 0
      if (booked < order.filledQty) return true
      note(order)
      return false
    })
    if (held.length > 0 && held.length === waiting) tally.heldBack++
    for (const order of openOrders(saved.ledger))
      if (order.status === "pending" && now - order.createdTs >= ANSWER_MS) {
        note({ ...order, status: "unknown", updatedTs: now })
        tally.lost++
      }
    settleMarkets()
  }

  /** A result is booked once every order of its market is over, so that no fill can come after it. */
  function settleMarkets(): void {
    for (const [ticker, { result, ts }] of Object.entries(saved.results))
      if (canSettle(saved.ledger, ticker))
        saved.account = recordResult(saved.account, ticker, result, ts)
      else tally.resultsHeld++
    saved.results = Object.fromEntries(
      Object.entries(saved.results).filter(
        ([ticker]) => !saved.account.results[ticker]
      )
    )
  }

  function readLists(now: number): void {
    const lists = exchange.lists(now)
    if (lists) takeIn(lists, now)
    else tally.failedLists++
    const inDoubt =
      !lists ||
      held.length > 0 ||
      openOrders(saved.ledger).some(({ status }) => status === "unknown")
    nextLists = now + (inDoubt ? TICK_MS : LISTS_MS)
  }

  /** Books what the lists show, and gives up the orders that they prove never arrived. */
  function takeIn(lists: Lists, now: number): void {
    lists.fills.forEach(book)
    held.push(...lists.orders)
    settleOrders(now)
    for (const order of openOrders(saved.ledger)) {
      if (order.status !== "unknown") continue
      const { clientId } = order
      // Promise 5: not seeing it counts only when it can trade no more, and only twice in a row.
      const isProof =
        lists.asOf > lastChance(order) &&
        now >= lastChance(order) + PROOF_MS &&
        !lists.orders.some((one) => one.clientId === clientId) &&
        !lists.fills.some((one) => one.clientId === clientId)
      const clean = isProof ? (unseen.get(clientId) ?? 0) + 1 : 0
      unseen.set(clientId, clean)
      if (clean < 2) continue
      must(
        !arrived.has(clientId) &&
          !paper.openOrders().some((one) => one.clientId === clientId),
        `${clientId} was given up although it exists`
      )
      const error = "It never arrived."
      note({ ...order, status: "rejected", error, updatedTs: now })
      tally.givenUp++
    }
    settleMarkets()
  }

  function restart(): void {
    saved = JSON.parse(JSON.stringify(saved)) as Saved
    saved.ledger = recoverLedger(saved.ledger)
    held = []
    unseen.clear()
    nextLists = 0
    tally.restarts++
  }

  /** The last one at or before `ts`. Nothing newer ever comes out of here. */
  const lastBefore = <T extends { ts: number }>(
    history: readonly T[],
    ts: number
  ): T | undefined => history.findLast((one) => one.ts <= ts)

  function viewOf(spec: MarketSpec, now: number): MarketView | null {
    const quote = quotes.get(spec.ticker)
    if (!quote) return null
    must(quote.ts <= now, "a price from the future")
    const [bid, ask] = [quote.bids[0], quote.asks[0]]
    const { ticker } = spec
    return {
      ts: now,
      spec,
      bid: bid?.price ?? null,
      ask: ask?.price ?? null,
      bidQty: bid?.qty ?? 0,
      askQty: ask?.qty ?? 0,
      quoteAgeMs: now - quote.ts,
      model: null,
      blended: null,
      lastWindowSd: null,
      newsWindow: false,
      past: {
        mid: (ago) =>
          lastBefore(middles.get(ticker) ?? [], now - ago * 1_000)?.mid ?? null,
        index: (ago) => lastBefore(indexes, now - ago * 1_000)?.value ?? null,
        bigNet: () => 0,
      },
      position: saved.account.positions[ticker] ?? flatPosition(ticker),
      orders: openOrders(saved.ledger).filter((one) => one.ticker === ticker),
    }
  }

  /** Promises 4 and 5 at the moment an order leaves, said again in the simplest way. */
  function judgeOrder(request: OrderRequest, view: MarketView): void {
    const { ticker, qty, reduceOnly, expiresTs } = request
    const { spec, position, ts } = view
    const all = openOrders(saved.ledger)
    const closesAll = reduceOnly && qty === Math.abs(position.qty)
    if (all.some((one) => one.ticker === ticker && one.status === "unknown")) {
      must(closesAll, "an order next to one that is in doubt")
      tally.closedInDoubt++
    }
    const isSale = request.book === "ask" ? position.qty > 0 : position.qty < 0
    if (reduceOnly)
      must(
        isSale && qty <= Math.abs(position.qty),
        "a sale of what is not held"
      )
    if (isSale) return
    must(qty <= limits.maxOrderContracts * CONTRACT, "an order too large")
    must(view.quoteAgeMs <= limits.maxQuoteAgeMs, "an order on an old price")
    must(all.length < limits.maxOpenOrders, "too many open orders")
    const recent = sent.filter((one) => one.ts > ts - 60_000).length
    must(recent < limits.maxOrdersPerMinute, "too many orders in a minute")
    const lastFill = expiresTs ?? ts
    must(
      lastFill <= spec.closeTs - limits.minSecondsToClose * 1_000,
      "an order too close to the end"
    )
  }

  /** What the limits get to see next to an order. */
  function contextOf(
    { spec, quoteAgeMs }: MarketView,
    now: number
  ): OrderContext {
    const { account } = saved
    const orders = openOrders(saved.ledger)
    const sentTimes = Object.values(saved.ledger)
      .map(({ order }) => order.createdTs)
      .filter((ts) => ts > now - 60_000)
    return { now, spec, quoteAgeMs, account, orders, sentTimes, limits }
  }

  /**
   * Promise 5, asked of the limits directly. The rule itself holds still while an order
   * is in doubt, so it never gets to hear this no. Somebody else might ask.
   */
  function judgeDoubt(view: MarketView, now: number): void {
    const { spec, position, ask } = view
    const inDoubt = view.orders.some(({ status }) => status === "unknown")
    const expiresTs = (Math.floor(now / 1_000) + 3) * 1_000
    if (!inDoubt || ask === null || expiresTs > spec.closeTs) return
    const context = contextOf(view, now)
    const refusal = (request: OrderRequest): string => {
      const check = checkOrder(request, context)
      return check.ok ? "" : check.reason
    }
    const opening: OrderRequest = {
      clientId: `doubt-${now}`,
      ticker: spec.ticker,
      book: "bid",
      price: ask,
      qty: CONTRACT,
      tif: "gtc",
      postOnly: false,
      reduceOnly: false,
      expiresTs,
      reason: "A test.",
    }
    const UNKNOWN = "It is not known yet what became of an earlier order"
    must(refusal(opening).startsWith(UNKNOWN), "an order next to one in doubt")
    tally.frozen++
    // Closing a part could trade twice. Closing everything cannot: the exchange caps it.
    const size = Math.abs(position.qty)
    if (size <= CONTRACT) return
    const closing: OrderRequest = {
      ...opening,
      book: position.qty > 0 ? "ask" : "bid",
      price: position.qty > 0 ? (view.bid ?? ask) : ask,
      tif: "ioc",
      reduceOnly: true,
      expiresTs: null,
    }
    must(refusal(closing).startsWith(UNKNOWN), "a part closed next to a doubt")
    const all = refusal({ ...closing, qty: size })
    // Next to another order that sells, selling everything could end up as a bet the other way.
    const hasTwin = view.orders.some(
      (order) => order.book === closing.book && !order.reduceOnly
    )
    must(
      hasTwin ? !all.startsWith(UNKNOWN) : all === "",
      `no way out of a doubt: ${all}`
    )
  }

  function trade(view: MarketView, now: number): void {
    const { ticker } = view.spec
    const step = stepRule(rule, saved.rules[ticker] ?? NEW_RULE_STATE, view)
    saved.rules = { ...saved.rules, [ticker]: step.state }
    for (const command of commandsOf("run", step, now)) {
      if (command.kind === "cancel") {
        saved.ledger = endOrder(saved.ledger, command.clientId, now)
        exchange.cancel(command.clientId, now)
        tally.canceled++
        continue
      }
      const { request } = command
      const check = checkOrder(request, contextOf(view, now))
      if (!check.ok) {
        refusals.add(check.reason.replaceAll(/\$?\d[\d.]*/g, "#"))
        continue
      }
      judgeOrder(request, view)
      const ledger = startOrder(saved.ledger, command, now)
      must(ledger !== null, "An order would have been sent twice.")
      saved.ledger = ledger
      // Dying here leaves an order on disk that nobody ever sent.
      if (chance(trouble.crash)) return restart()
      requests.set(request.clientId, { ts: now, request })
      sent.push({ ts: now, request })
      tally.sent++
      exchange.place(request, now)
    }
  }

  function look(news: readonly News[], now: number): void {
    for (const one of news) {
      must(one.ts <= now, "news from the future")
      if (one.ts < lastNewsTs) tally.outOfOrder++
      lastNewsTs = Math.max(lastNewsTs, one.ts)
      if (one.type === "fill") {
        if (!book(one.fill)) tally.repeated++
      } else {
        if (one.order.orderId === null && one.order.status === "rejected")
          tally.turnedDown++
        held.push(one.order)
      }
    }
    if (now >= nextLists) readLists(now)
    else settleOrders(now)

    // The limits count the worst case before an order leaves. So the stop rule, which
    // counts what is lost already, never has anything left to do.
    const stop = lossStop(saved.account, limits, now)
    must(stop === null, `the run has to stop: ${stop}`)
    for (const spec of specs.values()) {
      const view = spec.status === "open" ? viewOf(spec, now) : null
      if (!view) continue
      judgeDoubt(view, now)
      trade(view, now)
    }
    for (const { order, expiresTs } of ordersToRenew(saved.ledger, now)) {
      exchange.renew(order.clientId, expiresTs, now)
      tally.renewed++
    }
    if (chance(trouble.restart)) restart()
    if (now === diskAt) disk = JSON.stringify(saved)
  }

  /** Promises 3, 4 and 5 after every look, whatever may still happen from here. */
  function judgeBooks(now: number): void {
    const truth = paper.account()
    const paid = sum(openPositions(truth).map(({ cost }) => cost))
    must(Number.isSafeInteger(truth.cash) && truth.cash >= 0, "debts")
    must(truth.cash === truth.start + totalPnl(truth) - paid, "cash is off")
    for (const account of [truth, saved.account])
      for (const { qty, cost, realized, fees } of Object.values(
        account.positions
      ))
        must(
          [qty, cost, realized, fees].every(Number.isSafeInteger) &&
            cost >= 0 &&
            cost <= Math.abs(qty) * PRICE_ONE,
          "a position that makes no sense"
        )

    // On a market that is over nothing trades any more, even if the news is late.
    const able = paper
      .openOrders()
      .filter(({ ticker }) => !truth.results[ticker])
    const mine = openOrders(saved.ledger)
    const known = new Set(mine.map(({ clientId }) => clientId))
    for (const { clientId } of able)
      must(known.has(clientId), `${clientId} can trade and is out of sight`)

    const risk = totalRisk(openPositions(truth), able)
    must(risk <= limits.maxOpenLoss, "too much at risk")
    must(risk - totalPnl(truth) <= limits.maxTotalLoss, "the total loss")
    const today = Math.max(0, -pnlOnDay(truth, now))
    must(risk + today <= limits.maxDailyLoss, "the loss of the day")
    for (const position of Object.values(truth.positions)) {
      const here = able.filter(({ ticker }) => ticker === position.ticker)
      const worst =
        marketRisk(position, here) + position.fees - position.realized
      must(worst <= limits.maxMarketLoss, "too much at risk on one market")
    }
    // The best point depends on the order in which trades are booked, so this one goes by the bot's own books.
    const { account } = saved
    const ownRisk = totalRisk(openPositions(account), mine)
    const fall = ownRisk + drawdown(account)
    must(
      fall <= limits.maxDrawdown,
      `the fall from the best point: ${fall} of ${limits.maxDrawdown}`
    )
  }

  /** Promise 3 once every answer is in: the bot, the exchange and a plain count of the money agree. */
  function judgeEnd(now: number, lists: Lists): void {
    // Not seeing an order counts the second time.
    takeIn(lists, now)
    takeIn(lists, now)
    must(held.length === 0, "news that was never taken in")
    must(openOrders(saved.ledger).length === 0, "an order that never ended")
    must(
      Object.keys(saved.results).length === 0,
      "a result that was not booked"
    )
    must(paper.openOrders().length === 0, "an order that outlived its market")
    for (const { clientId, filledQty, status } of lists.orders) {
      const mine = saved.ledger[clientId]?.order
      must(
        mine?.filledQty === filledQty && mine.status === status,
        `${clientId} ended differently in the books`
      )
    }

    const truth = paper.account()
    let cash = CASH
    for (const { ticker, book: side, price, qty, fee } of lists.fills) {
      const sign = side === "bid" ? 1 : -1
      cash -= sign * price * qty + fee
      // In this plain count a NO contract is a YES contract sold: it costs a dollar when YES wins.
      if (truth.results[ticker] === "yes") cash += sign * qty * PRICE_ONE
    }
    must(truth.cash === cash, "the exchange lost count of the money")
    for (const account of [saved.account, replica]) {
      must(account.cash === cash, "the cash differs")
      must(account.fees === truth.fees, "the fees differ")
      must(totalPnl(account) === truth.cash - CASH, "the profit differs")
      must(openPositions(account).length === 0, "something is still held")
      expect(account.positions).toEqual(truth.positions)
      // What a market had cost when it was paid out, and the day a profit falls on, depend on the order of its fills.
      if (account !== replica && hasOutOfOrderDays) continue
      expect(account.settled).toEqual(truth.settled)
      expect(account.days).toEqual(truth.days)
    }
    if (!hasOutOfOrderDays && Object.keys(truth.days).length > 1)
      tally.exactMidnights++
  }

  for (const { now, events } of feed) {
    // Orders that arrive by now meet the book as it was before this moment.
    const news = exchange.advance(now)
    judgeTruth(now)
    for (const event of events) {
      hearTruth(event, now)
      exchange.push(event, now)
      judgeTruth(now)
      settleTruth(event, now)
      see(event, now)
    }
    news.push(...exchange.advance(now))
    look(news, now)
    judgeBooks(now)
  }
  const end = (feed.at(-1)?.now ?? 0) + 60_000
  exchange.advance(end)
  judgeTruth(end)
  judgeEnd(end, exchange.finalLists(end))

  for (const order of exchange.finalLists(end).orders)
    if (order.filledQty > 0 && order.filledQty < order.qty) tally.partFilled++
  return { tally, refusals, happened: exchange.happened, sent, disk }
}

const seeds = Array.from({ length: SEEDS }, (_, seed) => seed + 1)

/** Runs one seed and names it when a promise is broken. */
function runSeed(
  seed: number,
  isBad: boolean,
  feed: readonly Moment[] = feedOf(seed),
  diskAt: number | null = null
): Outcome {
  try {
    return run(seed, feed, isBad, diskAt)
  } catch (error) {
    const what = error instanceof Error ? error.message : String(error)
    throw new Error(`Seed ${seed}: ${what}`, { cause: error })
  }
}

describe("a rule on an exchange behind a bad line", () => {
  it(
    `keeps every promise on ${SEEDS} bad days`,
    { timeout: 60_000 + SEEDS * 200 },
    () => {
      const total = newTally()
      const names = Object.keys(total) as (keyof Tally)[]
      const refusals = new Set<string>()
      for (const seed of seeds) {
        const day = runSeed(seed, true)
        for (const name of names) total[name] += day.tally[name]
        for (const reason of day.refusals) refusals.add(reason)
      }
      // A handful of days proves little about how often things happen.
      if (SEEDS < 300) return
      for (const name of names)
        expect(total[name], name).toBeGreaterThan((LEAST[name] * SEEDS) / 300)
      // Every limit was in the way at least once.
      expect([...refusals].sort()).toEqual([
        "# orders went out in the last minute. The limit is #",
        "It could fill with less than # seconds left.",
        "The last price is # seconds old. The limit is #",
        "The order is for # contracts. The limit is #",
        "There are already # open orders. The limit is #",
        "This could bring the loss across everything open to # The limit is #",
        "This could bring the loss in total to # The limit is #",
        "This could bring the loss on this market to # The limit is #",
        "This could bring the loss since the best point to # The limit is #",
        "This could bring the loss today to # The limit is #",
      ])
    }
  )

  it(
    "does not change what happened before, whatever comes later",
    { timeout: 60_000 + SEEDS * 200 },
    () => {
      const random = createRandom(77)
      const some = seeds.slice(0, Math.ceil(SEEDS / 5))
      let compared = 0
      for (const seed of some) {
        const feed = feedOf(seed)
        const other = feedOf(seed + 500_000, opensOn(seed))
        const cut = 20 + Math.floor(random.uniform() * (feed.length - 40))
        const known = feed[cut]?.now ?? Infinity
        /** The same past with another future. */
        const joined = [...feed.slice(0, cut), ...other.slice(cut)]
        const past = (day: readonly Moment[]) => {
          const all = runSeed(seed, true, day, known - TICK_MS)
          return {
            happened: all.happened.filter(({ ts }) => ts < known),
            sent: all.sent.filter(({ ts }) => ts < known),
            disk: all.disk,
          }
        }
        const before = past(feed)
        expect(before.disk).not.toBeNull()
        expect(past(joined)).toEqual(before)
        compared += before.happened.length
      }
      expect(compared).toBeGreaterThan(some.length * 5)
    }
  )

  it("loses sight of nothing when the line is good and the bot stays up", () => {
    let sent = 0
    for (const seed of seeds.slice(0, 30)) {
      const { tally } = runSeed(seed, false)
      sent += tally.sent
      expect(tally).toMatchObject({
        lost: 0,
        givenUp: 0,
        frozen: 0,
        restarts: 0,
        failedLists: 0,
      })
    }
    if (SEEDS >= 30) expect(sent).toBeGreaterThan(200)
  })

  it("has days that end at midnight in New York, and days that do not", () => {
    expect(newYorkDay(MIDNIGHT - 1)).toBe("2026-12-28")
    expect(newYorkDay(MIDNIGHT)).toBe("2026-12-29")
    expect(newYorkDay(OPEN + LIFE_MS + 60_000)).toBe("2026-12-28")
  })
})
