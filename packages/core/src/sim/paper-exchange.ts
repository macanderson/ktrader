/**
 * A pretend exchange for one paper account.
 *
 * It hears the same live stream as everything else and works out what would have
 * become of our orders. Nobody else can see them, so doubts go against us:
 *
 * - An order that trades at once gets the size on offer at the prices on offer, and
 *   pays the fee. What it took stays gone for as long as that price is in the book.
 *   Some markets come without a book, only with their best prices. There nothing is
 *   offered or known to wait behind the best price.
 * - A waiting order joins the end of the queue. It fills once the size ahead of it
 *   has traded, or when somebody trades or offers through its price.
 * - Orders and cancels arrive after a delay and meet the book as it is by then.
 *
 * It has no clock. Every call says what time it is. An earlier time than the last one
 * counts as that one, because a caller can be late. When the clock itself was set back,
 * the caller says so with `setBack`.
 */
import type { BotEvent } from "../bot"
import type { Liquidity } from "../fees"
import { endingOf } from "../market"
import type { Book, BookLevel, Ending, MarketSpec, Print } from "../market"
import type { BookSide, Fill, Order, OrderRequest } from "../orders"
import {
  feeOnFill,
  freeCash,
  openPositions,
  recordFill,
  recordResult,
  totalRisk,
} from "../risk/account"
import type { Account, FeesOf } from "../risk/account"
import type { LiveEvent } from "../stream"
import { isValidPrice } from "../ticks"
import type { Price, Qty } from "../units"

export type PaperEvent = Extract<
  BotEvent,
  { type: "order" | "fill" | "settled" }
>

/** The newest prices of a market that the pretend exchange goes by. */
export interface PaperPicture {
  /** When they were right, by the exchange's clock. */
  ts: number
  /** `Book.seq`. Null where nobody knows it, as with the best prices alone. */
  seq: number | null
}

/** Why a waiting order is where it is in the line: what was there when it arrived, a newer picture with fewer contracts at its price, or a trade. */
export type QueueMove = "arrival" | "book" | "trade"

/**
 * What the pretend exchange did with an order, for the notes of studies alone
 * (`records/study-log.ts`). `ts` is the exchange's clock here, which the caller's `now` sets.
 */
export type PaperStep =
  /** It left, and is taken to arrive `delayMs` later. */
  | {
      kind: "sent"
      clientId: string
      ts: number
      arrivesTs: number
      delayMs: number
    }
  | {
      kind: "arrived"
      clientId: string
      ts: number
      picture: PaperPicture | null
    }
  /** How many contracts of others trade before it. Null while nobody can say. */
  | {
      kind: "queue"
      clientId: string
      ts: number
      ahead: Qty | null
      by: QueueMove
      picture: PaperPicture | null
      /** The trade that moved it. */
      print?: PrintSeen
    }
  | {
      kind: "fill"
      clientId: string
      ts: number
      price: Price
      qty: Qty
      maker: boolean
      picture: PaperPicture | null
      /** The trade that reached a waiting order. Left out when the book did it. */
      print?: PrintSeen
    }

/** One trade of others. `ts` is the exchange's own time. */
export type PrintSeen = Pick<Print, "id" | "ts" | "price" | "qty">

export interface PaperExchange {
  /** Takes in one event of the live stream and answers with everything that came of it. */
  push(event: LiveEvent, now: number): PaperEvent[]
  /** Only lets time pass, so that orders arrive and expire while the stream is quiet. */
  advance(now: number): PaperEvent[]
  /** The clock that tells `now` was set back by `ms`. What is on its way still arrives after the same delay. */
  setBack(ms: number): void
  /** Sends an order. What becomes of it is reported later. An id that was used before sends nothing. */
  place(request: OrderRequest, now: number): Order
  cancel(clientId: string, now: number): void
  /** Moves the expiry of a waiting order, which keeps its place in the queue. */
  renew(clientId: string, expiresTs: number, now: number): void
  /** Pays out a market whose result did not come through the stream. */
  settle(ticker: string, result: Ending, now: number): PaperEvent[]
  /** Every order that may still trade. */
  openOrders(): Order[]
  /**
   * A book as the next order finds it. The real book goes on showing what our
   * orders took on paper, so that comes off here for as long as its price is
   * shown. A price that is used up stays, with nothing in it.
   */
  left(book: Book): Book
  account(): Account
}

export interface PaperOptions {
  /** Fresh from `openAccount`, or the saved one. */
  account: Account
  /** Milliseconds from sending an order or a cancel to its effect. An order meant to trade at once expires after 3 seconds, so this has to be well below that. */
  delayMs: number
  /** Hears every step of every order. Nothing here goes by what it does. */
  trace?: (step: PaperStep) => void
}

interface Market {
  spec: MarketSpec
  /** What others offer on each side, best price first. Null until there is a picture. */
  levels: Record<BookSide, BookLevel[]> | null
  /**
   * A whole book has come on this connection. Without one only the best prices are
   * news, so a level that was best before cannot be said to be there still.
   */
  hasBook: boolean
  /** The time of that picture. */
  seenTs: number
  seq: number | null
  /** Contracts that we took from a price that is still shown. */
  taken: Record<BookSide, Map<Price, Qty>>
}

interface OwnOrder {
  order: Order
  liveTs: number
  queue: Queue
  /** Trades already counted, in case the stream repeats itself. */
  prints: Set<string>
  /** The place in the line that `trace` heard last. Left out before the first one. */
  told?: Qty | null
}

/**
 * How many contracts of others trade before an order of ours, as each picture of the
 * book tells it, less what traded since that picture. Only pictures that show fewer
 * than all earlier ones are kept, so the last one counts. The older ones are there for
 * trades that are reported late: those have to come off them, but not off a newer
 * picture, which is already without them.
 */
type Queue = readonly { ts: number; ahead: Qty }[]

const OPPOSITE: Record<BookSide, BookSide> = { bid: "ask", ask: "bid" }

const isBetter = (book: BookSide, price: Price, than: Price): boolean =>
  book === "bid" ? price > than : price < than

/** Whether an order at `price` can trade with one at `other` on the opposite side. */
const meets = (book: BookSide, price: Price, other: Price): boolean =>
  book === "bid" ? other <= price : other >= price

const openQty = ({ qty, filledQty }: Order): Qty => qty - filledQty

export function createPaperExchange(options: PaperOptions): PaperExchange {
  const { delayMs, trace } = options
  let { account } = options
  let clock = -Infinity
  let lastId = 0
  let events: PaperEvent[] = []
  /** Orders that may still trade, oldest first. */
  let open: OwnOrder[] = []
  /** All orders, by our own id. */
  const known = new Map<string, Order>()
  const markets = new Map<string, Market>()
  const onTheWay: { at: number; arrive: (ts: number) => void }[] = []

  const send = (now: number, arrive: (ts: number) => void): void => {
    clock = Math.max(clock, now)
    onTheWay.push({ at: clock + delayMs, arrive })
  }

  /** Runs `change` at `now`, after everything that was due before it. */
  function at(now: number, change?: () => void): PaperEvent[] {
    clock = Math.max(clock, now)
    for (let next = onTheWay[0]; next && next.at <= clock; next = onTheWay[0]) {
      onTheWay.shift()
      dropExpired(next.at)
      next.arrive(next.at)
    }
    dropExpired(clock)
    change?.()
    const happened = events
    events = []
    return happened
  }

  /** Tells where a waiting order is in the line, when that is news. */
  function tellQueue(
    own: OwnOrder,
    market: Market,
    ts: number,
    by: QueueMove,
    print?: Print
  ): void {
    if (!trace) return
    const known = aheadIn(own.queue)
    const ahead = known === Infinity ? null : Math.max(0, known)
    if (own.told === ahead) return
    own.told = ahead
    trace({
      ...{ kind: "queue", clientId: own.order.clientId, ts, ahead, by },
      picture: pictureOf(market),
      ...(print && { print: seenPrint(print) }),
    })
  }

  /* Orders */

  function report(order: Order, ts: number, changes: Partial<Order>): void {
    Object.assign(order, changes, { updatedTs: ts })
    if (order.status !== "resting")
      open = open.filter((one) => one.order !== order)
    events.push({ type: "order", ts, order: { ...order } })
  }

  function dropExpired(ts: number): void {
    for (const { order } of open) {
      if (order.status !== "resting") continue
      const closeTs = markets.get(order.ticker)?.spec.closeTs ?? ts
      if (ts >= closeTs)
        report(order, ts, { status: "canceled", error: "The market closed." })
      else if (order.expiresTs !== null && ts >= order.expiresTs)
        report(order, ts, { status: "canceled", error: "It expired." })
    }
  }

  function arrive(own: OwnOrder, ts: number): void {
    const { order } = own
    const market = markets.get(order.ticker)
    trace?.({
      ...{ kind: "arrived", clientId: order.clientId, ts },
      picture: market ? pictureOf(market) : null,
    })
    const problem = market
      ? refusal(order, market, ts)
      : "This market is not being followed."
    if (problem !== null || !market)
      return report(order, ts, { status: "rejected", error: problem })

    own.liveTs = ts
    order.orderId = `paper-${++lastId}`
    const isBlocked = takeOffers(order, market, ts)
    if (openQty(order) === 0) return report(order, ts, { status: "filled" })
    if (isBlocked || order.tif === "ioc") {
      const error = isBlocked ? "An order of our own was in the way." : null
      return report(order, ts, { status: "canceled", error })
    }
    joinQueue(own, market)
    tellQueue(own, market, ts, "arrival")
    report(order, ts, { status: "resting" })
  }

  function refusal(order: Order, market: Market, ts: number): string | null {
    const { spec, levels } = market
    const { book, price, expiresTs } = order
    if (spec.status !== "open" || ts < spec.openTs || ts >= spec.closeTs)
      return "The market is not open."
    if (!isValidPrice(price, spec.bands))
      return "This market does not accept that price."
    if (expiresTs !== null && expiresTs <= ts) return "It expired on the way."
    if (order.reduceOnly) {
      const held = account.positions[order.ticker]?.qty ?? 0
      return held === 0 || (book === "ask") !== held > 0
        ? "There is nothing for it to close."
        : null
    }
    const offers = [levels?.[OPPOSITE[book]][0]?.price, ownBest(order)]
    if (
      order.postOnly &&
      offers.some((offer) => offer !== undefined && meets(book, price, offer))
    )
      return "It would have traded at once."

    const orders = open
      .filter((one) => one.order.status === "resting")
      .map((one) => one.order)
    const feesOf: FeesOf = (ticker) => markets.get(ticker)?.spec.fees
    const held = openPositions(account)
    return freeCash(account, totalRisk(held, [...orders, order], feesOf)) < 0
      ? "There is not enough cash."
      : null
  }

  /** The best price at which we wait on the other side of this order. */
  const ownBest = ({ ticker, book }: Order): Price | undefined =>
    inLine(ticker, OPPOSITE[book])[0]?.order.price

  /** Our waiting orders on one side of a market, the first to trade first. */
  const inLine = (ticker: string, book: BookSide): OwnOrder[] =>
    open
      .filter(
        ({ order }) =>
          order.status === "resting" &&
          order.ticker === ticker &&
          order.book === book
      )
      .sort((a, b) =>
        book === "bid"
          ? b.order.price - a.order.price
          : a.order.price - b.order.price
      )

  /* Trading */

  function fill(
    order: Order,
    price: Price,
    qty: Qty,
    liquidity: Liquidity,
    market: Market,
    ts: number,
    print?: Print
  ): void {
    const { spec } = market
    const { clientId, ticker, book, orderId, filledQty, avgPrice } = order
    const fee = feeOnFill(book, price, qty, spec.fees, liquidity)
    const trade: Fill = {
      id: `paper-${++lastId}`,
      orderId: orderId ?? "",
      clientId,
      ticker,
      book,
      price,
      qty,
      maker: liquidity === "maker",
      fee,
      ts,
    }
    order.filledQty = filledQty + qty
    order.avgPrice =
      ((avgPrice ?? 0) * filledQty + price * qty) / order.filledQty
    order.fees += fee
    account = recordFill(account, trade)
    events.push({ type: "fill", ts, fill: trade })
    trace?.({
      ...{ kind: "fill", clientId, ts, price, qty, maker: trade.maker },
      picture: pictureOf(market),
      ...(print && { print: seenPrint(print) }),
    })
  }

  /** Buys what others offer within the limit. True when it ran into an order of our own, which the exchange does not allow. */
  function takeOffers(order: Order, market: Market, ts: number): boolean {
    const { book, price, ticker, reduceOnly } = order
    const other = OPPOSITE[book]
    const own = ownBest(order)
    const held = Math.abs(account.positions[ticker]?.qty ?? 0)
    const wanted = reduceOnly ? Math.min(order.qty, held) : order.qty
    for (const level of market.levels?.[other] ?? []) {
      if (!meets(book, price, level.price)) break
      if (own !== undefined && !isBetter(other, level.price, own)) break
      const got = take(market, other, level, wanted - order.filledQty)
      if (got > 0) fill(order, level.price, got, "taker", market, ts)
    }
    return own !== undefined && meets(book, price, own)
  }

  /** Someone trades with the waiting orders on one side. */
  function meetPrint(print: Print, ts: number): void {
    const market = markets.get(print.ticker)
    if (!market || print.block) return
    // Whoever buys YES trades with the offers. Whoever buys NO trades with the bids.
    const book = print.taker === "yes" ? "ask" : "bid"
    let left = print.qty
    for (const own of inLine(print.ticker, book)) {
      const { order, liveTs, prints } = own
      const isThrough = isBetter(book, order.price, print.price)
      if (!isThrough && order.price !== print.price) continue
      if (print.ts <= liveTs || prints.has(print.id)) continue
      prints.add(print.id)
      own.queue = moveUp(own.queue, print.ts, left)
      // What goes past the queue reaches us.
      const past = isThrough ? left : -aheadIn(own.queue)
      if (past <= 0) {
        tellQueue(own, market, ts, "trade", print)
        continue
      }
      // Now nobody is ahead, and one large order can be reported as several trades of the same moment.
      own.queue = [{ ts: print.ts - 1, ahead: 0 }]
      tellQueue(own, market, ts, "trade", print)
      const got = Math.min(openQty(order), past)
      left -= got
      fillWaiting(own, got, market, ts, print)
    }
  }

  function fillWaiting(
    { order }: OwnOrder,
    qty: Qty,
    market: Market,
    ts: number,
    print?: Print
  ): void {
    fill(order, order.price, qty, "maker", market, ts, print)
    report(order, ts, openQty(order) === 0 ? { status: "filled" } : {})
  }

  /* The market */

  /**
   * A new picture of the book, or only of its best prices. An older one than the
   * last is ignored.
   */
  function show(
    ticker: string,
    seenTs: number,
    isBook: boolean,
    seq: number | null,
    next: (last: Record<BookSide, BookLevel[]>) => Record<BookSide, BookLevel[]>
  ): void {
    const market = markets.get(ticker)
    if (!market || seenTs < market.seenTs) return
    market.seenTs = seenTs
    market.seq = seq
    market.hasBook ||= isBook
    // Without a book the levels of the last picture are not added to the new one.
    const last = market.hasBook ? market.levels : null
    market.levels = next(last ?? { bid: [], ask: [] })
    for (const book of ["bid", "ask"] as const) {
      // Most of the time nothing was taken, and every bot on paper sees every book.
      if (market.taken[book].size === 0) continue
      const shown = new Set(market.levels[book].map(({ price }) => price))
      const best = market.levels[book][0]?.price
      for (const price of market.taken[book].keys()) {
        // Behind a best price alone, what was taken may still be there when it is the best again.
        const isHidden =
          !market.hasBook && best !== undefined && isBetter(book, best, price)
        if (!shown.has(price) && !isHidden) market.taken[book].delete(price)
      }
    }
    for (const book of ["bid", "ask"] as const)
      for (const own of inLine(ticker, book)) meetBook(own, market)
  }

  /** Others who offer at the price of a waiting order would have traded with it. */
  function meetBook(own: OwnOrder, market: Market): void {
    const { book, price } = own.order
    joinQueue(own, market)
    tellQueue(own, market, clock, "book")
    let got = 0
    for (const level of market.levels?.[OPPOSITE[book]] ?? []) {
      if (!meets(book, price, level.price)) break
      got += take(market, OPPOSITE[book], level, openQty(own.order) - got)
    }
    if (got > 0) fillWaiting(own, got, market, clock)
  }

  function follow(specs: readonly MarketSpec[]): void {
    const listed = new Set(specs.map(({ ticker }) => ticker))
    for (const [ticker, { spec }] of markets) {
      if (listed.has(ticker) || spec.closeTs >= clock) continue
      // Without its market no order can get through, so the ids are not needed any more either.
      markets.delete(ticker)
      for (const order of known.values())
        if (order.ticker === ticker) known.delete(order.clientId)
    }
    for (const spec of specs) {
      const market = markets.get(spec.ticker)
      if (market) market.spec = spec
      else
        markets.set(spec.ticker, {
          spec,
          levels: null,
          hasBook: false,
          seenTs: -Infinity,
          seq: null,
          taken: { bid: new Map(), ask: new Map() },
        })
      if (spec.status !== "open")
        for (const book of ["bid", "ask"] as const)
          for (const { order } of inLine(spec.ticker, book))
            report(order, clock, {
              status: "canceled",
              error: `The market is ${spec.status}.`,
            })
      const ending = endingOf(spec)
      if (ending !== null) payOut(spec.ticker, ending)
    }
  }

  function payOut(ticker: string, result: Ending): void {
    if (account.results[ticker]) return
    const held = account.positions[ticker]?.qty ?? 0
    account = recordResult(account, ticker, result, clock)
    const after = account.positions[ticker]
    if (held === 0 || !after) return
    const pnl = after.realized - after.fees
    events.push({ type: "settled", ts: clock, ticker, pnl })
  }

  function hear(event: LiveEvent): void {
    switch (event.type) {
      case "hello":
        // A new connection. What was seen before it is out of date.
        for (const market of markets.values()) {
          market.levels = null
          market.hasBook = false
          market.seenTs = -Infinity
          market.seq = null
        }
        return
      case "markets":
        return follow(event.markets)
      case "book": {
        const { ticker, ts, bids, asks, seq = null } = event.book
        return show(ticker, ts, true, seq, () => ({ bid: bids, ask: asks }))
      }
      case "quotes":
        for (const { ticker, ts, bid, bidQty, ask, askQty } of event.quotes)
          show(ticker, ts, false, null, (last) => ({
            bid: withBest(last.bid, "bid", bid, bidQty),
            ask: withBest(last.ask, "ask", ask, askQty),
          }))
        return
      case "prints":
        for (const print of event.prints) meetPrint(print, clock)
        return
      case "index":
      case "health":
      case "bye":
        return
    }
  }

  return {
    push: (event, now) => at(now, () => hear(event)),
    advance: (now) => at(now),
    setBack(ms) {
      clock -= ms
      for (const one of onTheWay) one.at -= ms
      for (const own of open) own.liveTs -= ms
    },
    settle: (ticker, result, now) => at(now, () => payOut(ticker, result)),
    place(request, now) {
      const existing = known.get(request.clientId)
      if (existing) return { ...existing }
      const order: Order = {
        ...request,
        orderId: null,
        status: "pending",
        filledQty: 0,
        avgPrice: null,
        fees: 0,
        createdTs: now,
        updatedTs: now,
        error: null,
      }
      const own: OwnOrder = {
        order,
        liveTs: Infinity,
        queue: [],
        prints: new Set(),
      }
      known.set(order.clientId, order)
      open.push(own)
      send(now, (ts) => arrive(own, ts))
      trace?.({
        ...{ kind: "sent", clientId: order.clientId, ts: clock, delayMs },
        arrivesTs: clock + delayMs,
      })
      return { ...order }
    },
    cancel(clientId, now) {
      send(now, (ts) => {
        const order = known.get(clientId)
        if (order?.status === "resting")
          report(order, ts, { status: "canceled" })
      })
    },
    renew(clientId, expiresTs, now) {
      send(now, (ts) => {
        const order = known.get(clientId)
        if (order?.status === "resting") report(order, ts, { expiresTs })
      })
    },
    openOrders: () => open.map(({ order }) => ({ ...order })),
    left(book) {
      const taken = markets.get(book.ticker)?.taken
      if (!taken || taken.bid.size + taken.ask.size === 0) return book
      const bids = without(book.bids, taken.bid)
      return { ...book, bids, asks: without(book.asks, taken.ask) }
    },
    account: () => account,
  }
}

/** Null before there are any prices. */
const pictureOf = ({ seenTs, seq }: Market): PaperPicture | null =>
  seenTs === -Infinity ? null : { ts: seenTs, seq }

const seenPrint = ({ id, ts, price, qty }: Print): PrintSeen => ({
  ...{ id, ts, price, qty },
})

/** The levels less what we took from each. */
const without = (
  levels: readonly BookLevel[],
  taken: ReadonlyMap<Price, Qty>
): BookLevel[] =>
  levels.map(({ price, qty }) => ({
    price,
    qty: Math.max(0, qty - (taken.get(price) ?? 0)),
  }))

/** The levels of a book with the best one replaced. Better ones are gone, worse ones stay as they were last seen. */
const withBest = (
  levels: readonly BookLevel[],
  book: BookSide,
  price: Price | null,
  qty: Qty
): BookLevel[] =>
  price === null
    ? []
    : [
        { price, qty },
        ...levels.filter((level) => isBetter(book, price, level.price)),
      ]

const aheadIn = (queue: Queue): Qty => queue.at(-1)?.ahead ?? Infinity

/** Looks up how many contracts of others wait at the price of an order. */
function joinQueue(own: OwnOrder, { levels, seenTs }: Market): void {
  if (levels === null) return
  const { book, price } = own.order
  const shown = levels[book].find((level) => level.price === price)
  const last = levels[book].at(-1)
  // Beyond the last known level nobody can say.
  if (!shown && last && isBetter(book, last.price, price)) return
  const ahead = shown?.qty ?? 0
  if (ahead < aheadIn(own.queue))
    own.queue = [...own.queue, { ts: seenTs, ahead }]
}

/** Somebody traded `qty` at the price of the order. A negative number is what goes past the queue. */
function moveUp(queue: Queue, ts: number, qty: Qty): Queue {
  const next: { ts: number; ahead: Qty }[] = []
  for (const picture of queue) {
    const ahead = picture.ts < ts ? picture.ahead - qty : picture.ahead
    if (ahead < aheadIn(next)) next.push({ ts: picture.ts, ahead })
  }
  return next
}

/** Takes up to `wanted` contracts from one level and remembers it, because the real book will go on showing them. */
function take(
  { taken }: Market,
  book: BookSide,
  { price, qty }: BookLevel,
  wanted: Qty
): Qty {
  const before = taken[book].get(price) ?? 0
  const got = Math.max(0, Math.min(wanted, qty - before))
  if (got > 0) taken[book].set(price, before + got)
  return got
}
