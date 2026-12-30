/**
 * A small exchange in memory, for tests: order books, orders, fills, positions,
 * money and order groups, following Kalshi's documented rules. No network. Our
 * own orders stand last in the queue at their price, so tests never fill too easily.
 */
import { isValidPrice, paidFor, PRICE_ONE, tradeFee } from "@ktrader/core"
import type {
  BookSide,
  Ending,
  MarketSpec,
  Micros,
  Position,
  Price,
  Print,
  Qty,
  Side,
} from "@ktrader/core"

/** What the exchange answers when it says no. */
export class Refusal extends Error {
  override readonly name = "Refusal"
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details?: string
  ) {
    super(code)
  }
}

export interface NewOrder {
  clientId: string
  ticker: string
  book: BookSide
  price: Price
  qty: Qty
  tif: "ioc" | "gtc"
  postOnly: boolean
  reduceOnly: boolean
  expiresTs: number | null
  groupId: string | null
}

export interface MockOrder extends NewOrder {
  orderId: string
  filled: Qty
  status: "resting" | "canceled" | "executed"
  fees: Record<"taker" | "maker", Micros>
  /** Money that changed hands, by role. */
  spent: Record<"taker" | "maker", Micros>
  createdTs: number
  updatedTs: number
}

export interface MockFill {
  id: string
  order: Pick<MockOrder, "orderId" | "clientId" | "ticker" | "book">
  price: Price
  qty: Qty
  maker: boolean
  fee: Micros
  ts: number
  /** The position right after it. */
  position: Qty
}

export interface MockGroup {
  id: string
  /** Kalshi runs several exchanges side by side. The Bitcoin markets are on 2. */
  shard: number
  limit: Qty
  tripped: boolean
  recent: { ts: number; qty: Qty }[]
}

export type GroupEvent = "created" | "triggered" | "reset" | "deleted"

/** Everything that happens, for whoever wants to tell the outside world. */
export interface ExchangeListener {
  book: (ticker: string, side: BookSide, price: Price, delta: Qty) => void
  print: (print: Print) => void
  fill: (fill: MockFill) => void
  order: (order: MockOrder) => void
  group: (group: MockGroup, event: GroupEvent) => void
}

/** What the account looked like at one moment. */
export interface AccountView {
  ts: number
  orders: MockOrder[]
  fills: MockFill[]
  positions: Position[]
  /** On the exchange of these markets. */
  cash: Micros
  /** On Kalshi's main exchange. */
  elsewhere: Micros
}

/** Kalshi's exchanges by number: the main one, and the one that the crypto markets trade on. */
export const MAIN_EXCHANGE = 0
export const CRYPTO_EXCHANGE = 2

/** Money that moves from one of Kalshi's exchanges to another, inside the account. */
export interface MockTransfer {
  id: string
  clientId: string | null
  from: number
  to: number
  amount: Micros
  status: "pending" | "complete" | "failed"
  createdTs: number
}

/** Money that the owner paid in or took out. */
export interface MockPayment {
  id: string
  kind: "deposit" | "withdrawal"
  amount: Micros
  createdTs: number
}

type Levels = Map<Price, Qty>

export class MemoryExchange {
  readonly markets = new Map<string, MarketSpec>()
  readonly prints: Print[] = []
  readonly groups = new Map<string, MockGroup>()
  /** `trading`: cancels still work. `exchange`: nothing does. */
  paused: "trading" | "exchange" | null = null
  /** The money on the exchange of these markets. Orders spend this and nothing else. */
  cash: Micros = 1_000_000_000
  /** The money on Kalshi's main exchange. No order here can spend it. */
  elsewhere: Micros = 0
  /** False for an account that never had money on the exchange of these markets. Kalshi answers such an account in another way. */
  isFunded = true
  /** What becomes of a transfer that is asked for from now on. */
  transferring: MockTransfer["status"] = "complete"
  readonly transfers: MockTransfer[] = []
  readonly payments: MockPayment[] = []

  private readonly others = new Map<string, Record<BookSide, Levels>>()
  private readonly orders = new Map<string, MockOrder>()
  private readonly fills: MockFill[] = []
  private readonly positions = new Map<string, Position>()
  private readonly history: AccountView[] = []
  private lastId = 0

  constructor(
    private readonly listener: ExchangeListener,
    private readonly now: () => number,
    /** Fills in one group are counted over this long. Kalshi uses 15 seconds, 3 on demo. */
    private readonly groupWindowMs: number
  ) {
    this.remember()
  }

  addMarket(spec: MarketSpec): void {
    this.markets.set(spec.ticker, spec)
    this.others.set(spec.ticker, { bid: new Map(), ask: new Map() })
  }

  /** Replaces what everyone else has in the book. */
  setBook(
    ticker: string,
    book: Partial<Record<BookSide, readonly (readonly [Price, Qty])[]>>
  ): void {
    for (const side of ["bid", "ask"] as const) {
      const wanted = new Map(book[side] ?? [])
      const levels = this.side(ticker, side)
      for (const price of new Set([...levels.keys(), ...wanted.keys()]))
        this.move(ticker, side, price, wanted.get(price) ?? 0)
    }
  }

  /** The whole book, our own orders included. */
  levels(ticker: string, side: BookSide): [Price, Qty][] {
    const levels = new Map(this.side(ticker, side))
    for (const order of this.resting(ticker, side)) {
      const { price, qty, filled } = order
      levels.set(price, (levels.get(price) ?? 0) + qty - filled)
    }
    return [...levels].sort(([a], [b]) => (side === "bid" ? b - a : a - b))
  }

  place(input: NewOrder): MockOrder {
    this.expire()
    const { ticker, book, price } = input
    const market = this.markets.get(ticker)
    if (!market) throw new Refusal(404, "market_not_found")
    const now = this.now()
    if (now < market.openTs || now >= market.closeTs)
      throw new Refusal(409, "market_inactive")
    if (this.paused) throw new Refusal(409, `${this.paused}_is_paused`)
    if (this.resting().some(({ clientId }) => clientId === input.clientId))
      throw new Refusal(409, "order_already_exists")
    this.checkForm(input, market)
    const group = input.groupId === null ? null : this.group(input.groupId)
    if (group?.tripped)
      throw new Refusal(400, "exceeded_order_group_contracts_limit")
    const across = this.levels(ticker, other(book))[0]?.[0]
    if (input.postOnly && across !== undefined && crosses(input, across))
      throw new Refusal(400, "invalid_order", "post only cross")
    // A reducing order shrinks to the position and never turns it around.
    const closing = this.closable(input)
    const qty = input.reduceOnly ? closing : input.qty
    const each = book === "bid" ? price : PRICE_ONE - price
    const opening = qty - closing
    if (opening > 0 && !this.isFunded)
      throw new Refusal(404, "insufficient_shard_balance")
    // Kalshi's documentation does not say what it holds back for an order. The harder case: the worst price and the fee at it.
    const held = each * opening + tradeFee(each, opening, market.fees, "taker")
    if (opening > 0 && held > this.cash)
      throw new Refusal(400, "insufficient_balance")

    const order: MockOrder = {
      ...input,
      orderId: this.id("order"),
      filled: 0,
      status: "resting",
      fees: { taker: 0, maker: 0 },
      spent: { taker: 0, maker: 0 },
      createdTs: now,
      updatedTs: now,
    }
    this.take(order, qty)
    this.orders.set(order.orderId, order)
    if (order.status === "resting") {
      if (order.tif === "ioc" || group?.tripped) order.status = "canceled"
      else this.listener.book(ticker, book, price, order.qty - order.filled)
    }
    this.changed(order)
    return order
  }

  /** The combinations Kalshi turns down before looking at the market. */
  private checkForm(input: NewOrder, market: MarketSpec): void {
    const { tif, expiresTs, postOnly, reduceOnly, qty } = input
    if (tif === "ioc" && expiresTs !== null)
      throw new Refusal(400, "Cannot_specify_both_IoC_and_expiration_timestamp")
    if (tif === "ioc" && postOnly)
      throw new Refusal(400, "Post_only_but_execution_type_can't_rest")
    if (tif === "gtc" && reduceOnly)
      throw new Refusal(400, "invalid_order", "reduce only needs IoC")
    if (expiresTs !== null && expiresTs <= this.now())
      throw new Refusal(400, "EXPIRED_TIMESTAMP")
    if (!isValidPrice(input.price, market.bands))
      throw new Refusal(400, "invalid_price")
    if (!Number.isInteger(qty) || qty <= 0)
      throw new Refusal(400, "invalid_order_size")
  }

  /** Returns how many contracts were still waiting. */
  cancel(orderId: string): Qty {
    this.expire()
    if (this.paused === "exchange") throw new Refusal(409, "exchange_is_paused")
    const order = this.orders.get(orderId)
    if (order?.status !== "resting") throw new Refusal(404, "not_found")
    return this.drop(order)
  }

  /** Moves the expiry of a waiting order. Price and full size have to be repeated. */
  renew(
    orderId: string,
    { price, qty, expiresTs }: Pick<MockOrder, "price" | "qty" | "expiresTs">
  ): MockOrder {
    this.expire()
    if (this.paused) throw new Refusal(409, `${this.paused}_is_paused`)
    const order = this.orders.get(orderId)
    if (order?.status !== "resting") throw new Refusal(404, "not_found")
    if (price !== order.price || qty !== order.qty)
      throw new Refusal(400, "invalid_order", "only the expiry can change here")
    if (expiresTs !== null && expiresTs <= this.now())
      throw new Refusal(400, "EXPIRED_TIMESTAMP")
    if (expiresTs === order.expiresTs)
      throw new Refusal(400, "AMEND_ORDER_NO_OP")
    order.expiresTs = expiresTs
    this.changed(order)
    return order
  }

  /** Someone else trades against the book: buys YES up to `price`, or NO by selling YES down to it. */
  trade(ticker: string, taker: Side, price: Price, qty: Qty): void {
    this.expire()
    const side = taker === "yes" ? "ask" : "bid"
    const asked = { book: other(side), price }
    let left = qty
    for (const [level] of this.levels(ticker, side)) {
      if (left <= 0 || !crosses(asked, level)) return
      const there = this.side(ticker, side).get(level) ?? 0
      const taken = Math.min(there, left)
      if (taken > 0) {
        this.move(ticker, side, level, there - taken)
        this.print(ticker, taker, level, taken)
        left -= taken
      }
      for (const order of this.resting(ticker, side)) {
        // An earlier fill can trip the group and cancel the rest.
        if (order.price !== level || left <= 0 || order.status !== "resting")
          continue
        const filled = Math.min(order.qty - order.filled, left)
        left -= filled
        this.listener.book(ticker, side, level, -filled)
        this.print(ticker, taker, level, filled)
        this.fill(order, level, filled, true)
      }
    }
  }

  /** Two others trade with each other at a price of their own, past the order book. */
  blockTrade(ticker: string, taker: Side, price: Price, qty: Qty): void {
    this.print(ticker, taker, price, qty, true)
  }

  /** A number settles the market at that value between yes and no: what one YES contract pays. */
  settle(ticker: string, result: Ending): void {
    const market = this.markets.get(ticker)
    if (!market) throw new Error(`No market named ${ticker}`)
    for (const order of this.resting(ticker)) this.drop(order)
    this.markets.set(ticker, {
      ...market,
      status: "settled",
      ...(typeof result === "number"
        ? { result: null, payout: result }
        : { result }),
    })
    const position = this.positions.get(ticker)
    if (!position) return
    this.cash +=
      Math.abs(position.qty) * paidFor(position.qty > 0 ? "yes" : "no", result)
    this.positions.delete(ticker)
    this.remember()
  }

  createGroup(limit: Qty, shard = 2): MockGroup {
    const id = this.id("group")
    const group = { id, shard, limit, tripped: false, recent: [] }
    this.groups.set(group.id, group)
    this.listener.group(group, "created")
    return group
  }

  group(id: string): MockGroup {
    const group = this.groups.get(id)
    if (!group) throw new Refusal(404, "order_group_not_found")
    return group
  }

  trip(id: string): void {
    const group = this.group(id)
    group.tripped = true
    for (const order of this.inGroup(id)) this.drop(order)
    this.listener.group(group, "triggered")
  }

  resetGroup(id: string): void {
    const group = this.group(id)
    group.tripped = false
    group.recent = []
    this.listener.group(group, "reset")
  }

  deleteGroup(id: string): void {
    const group = this.group(id)
    for (const order of this.inGroup(id)) this.drop(order)
    this.groups.delete(id)
    this.listener.group(group, "deleted")
  }

  inGroup(id: string): MockOrder[] {
    return this.resting().filter(({ groupId }) => groupId === id)
  }

  resting(ticker?: string, side?: BookSide): MockOrder[] {
    return [...this.orders.values()].filter(
      (order) =>
        order.status === "resting" &&
        (ticker === undefined || order.ticker === ticker) &&
        (side === undefined || order.book === side)
    )
  }

  /** Orders end on time without anyone asking. Call this often. */
  expire(): void {
    const now = this.now()
    for (const order of this.resting()) {
      const closeTs = this.markets.get(order.ticker)?.closeTs ?? Infinity
      if (now >= Math.min(order.expiresTs ?? Infinity, closeTs))
        this.drop(order)
    }
  }

  /** The account as a test wants it before anything happens: so much on the exchange of these markets, so much on the main one. */
  open(cash: Micros, elsewhere: Micros = 0): void {
    this.cash = cash
    this.elsewhere = elsewhere
    this.remember()
  }

  /** Somebody pays money in, or takes some out when it is below zero. On the exchange of these markets, unless another one is named. */
  deposit(amount: Micros, shard: number = CRYPTO_EXCHANGE): void {
    if (shard === CRYPTO_EXCHANGE) {
      this.cash += amount
      if (amount > 0) this.isFunded = true
    } else this.elsewhere += amount
    this.payments.push({
      id: this.id("payment"),
      kind: amount < 0 ? "withdrawal" : "deposit",
      amount: Math.abs(amount),
      createdTs: this.now(),
    })
    this.remember()
  }

  /** A person trades by hand: an order that fills at once or not at all, with an id that no program gave it. */
  byHand(ticker: string, book: BookSide, price: Price, qty: Qty): MockOrder {
    return this.place({
      clientId: this.id("hand"),
      ticker,
      book,
      price,
      qty,
      tif: "ioc",
      postOnly: false,
      reduceOnly: false,
      expiresTs: null,
      groupId: null,
    })
  }

  /**
   * Moves money between the main exchange and the exchange of these markets. A
   * transfer that waits has left where it came from and has not arrived yet.
   */
  transfer(
    input: Pick<MockTransfer, "clientId" | "from" | "to" | "amount">
  ): MockTransfer {
    const { clientId, from, to, amount } = input
    const known = [MAIN_EXCHANGE, CRYPTO_EXCHANGE]
    if (!known.includes(from) || !known.includes(to) || from === to)
      throw new Refusal(400, "invalid_parameters", "exchange shard")
    if (!Number.isSafeInteger(amount) || amount <= 0)
      throw new Refusal(400, "invalid_parameters", "amount")
    const isRepeat = this.transfers.some(
      (one) =>
        clientId !== null && one.clientId === clientId && one.from === from
    )
    if (isRepeat) throw new Refusal(409, "transfer_already_exists")
    const there = from === CRYPTO_EXCHANGE ? this.cash : this.elsewhere
    if (amount > there) throw new Refusal(400, "insufficient_balance")
    const transfer: MockTransfer = {
      id: this.id("transfer"),
      clientId,
      from,
      to,
      amount,
      status: this.transferring,
      createdTs: this.now(),
    }
    this.transfers.push(transfer)
    if (transfer.status !== "failed") this.add(from, -amount)
    if (transfer.status === "complete") this.add(to, amount)
    this.remember()
    return transfer
  }

  /** Every transfer that waits arrives. */
  finishTransfers(): void {
    for (const transfer of this.transfers) {
      if (transfer.status !== "pending") continue
      transfer.status = "complete"
      this.add(transfer.to, transfer.amount)
    }
    this.remember()
  }

  private add(shard: number, amount: Micros): void {
    if (shard === CRYPTO_EXCHANGE) {
      this.cash += amount
      if (amount > 0) this.isFunded = true
    } else this.elsewhere += amount
  }

  /** The account as it was `lagMs` ago. Kalshi's reads can trail behind its own answers. */
  account(lagMs: number): AccountView {
    this.expire()
    const ts = this.now() - lagMs
    const view = this.history.filter((past) => past.ts <= ts).at(-1)
    const { cash, elsewhere } = this
    return view ? { ...view, ts } : { ...EMPTY, cash, elsewhere, ts }
  }

  private side(ticker: string, side: BookSide): Levels {
    const levels = this.others.get(ticker)?.[side]
    if (!levels) throw new Error(`No market named ${ticker}`)
    return levels
  }

  private move(ticker: string, side: BookSide, price: Price, qty: Qty): void {
    const levels = this.side(ticker, side)
    const delta = qty - (levels.get(price) ?? 0)
    if (qty > 0) levels.set(price, qty)
    else levels.delete(price)
    if (delta !== 0) this.listener.book(ticker, side, price, delta)
  }

  /** A new order trades at once against whatever is in the book. */
  private take(order: MockOrder, qty: Qty): void {
    const { ticker, book } = order
    const side = other(book)
    for (const [level, there] of this.levels(ticker, side)) {
      if (order.filled >= qty || !crosses(order, level)) return
      const theirs = this.side(ticker, side).get(level) ?? 0
      const taken = Math.min(theirs, qty - order.filled)
      if (taken > 0) {
        this.move(ticker, side, level, theirs - taken)
        this.print(ticker, book === "bid" ? "yes" : "no", level, taken)
        this.fill(order, level, taken, false)
      }
      // The rest of this level is our own. Kalshi cancels the newer order instead of trading with ourselves.
      if (order.filled < qty && there > theirs) {
        order.status = "canceled"
        return
      }
    }
  }

  private fill(order: MockOrder, price: Price, qty: Qty, maker: boolean): void {
    const spec = this.markets.get(order.ticker)
    if (!spec) return
    const role = maker ? "maker" : "taker"
    const fee = tradeFee(price, qty, spec.fees, role)
    const position = this.positions.get(order.ticker) ?? {
      ticker: order.ticker,
      qty: 0,
      cost: 0,
      realized: 0,
      fees: 0,
    }
    this.positions.set(order.ticker, position)
    this.cash += addTrade(position, order.book, price, qty) - fee
    position.fees += fee
    order.filled += qty
    order.fees[role] += fee
    order.spent[role] += price * qty
    order.updatedTs = this.now()
    if (order.filled === order.qty) order.status = "executed"
    const fill: MockFill = {
      id: this.id("trade"),
      order,
      price,
      qty,
      maker,
      fee,
      ts: this.now(),
      position: position.qty,
    }
    this.fills.push(fill)
    this.listener.fill(fill)
    if (maker) this.changed(order)
    this.count(order.groupId, qty)
  }

  /** Trips a group when too much of it fills in a short time. */
  private count(groupId: string | null, qty: Qty): void {
    const group = groupId === null ? undefined : this.groups.get(groupId)
    if (!group) return
    const now = this.now()
    group.recent = group.recent.filter(
      ({ ts }) => ts > now - this.groupWindowMs
    )
    group.recent.push({ ts: now, qty })
    const total = group.recent.reduce((sum, recent) => sum + recent.qty, 0)
    if (total > group.limit && !group.tripped) this.trip(group.id)
  }

  /** How much of an order would only close what we hold. */
  private closable({ ticker, book, qty }: NewOrder): Qty {
    const held = this.positions.get(ticker)?.qty ?? 0
    return Math.min(qty, Math.max(0, book === "ask" ? held : -held))
  }

  private drop(order: MockOrder): Qty {
    const left = order.qty - order.filled
    order.status = "canceled"
    order.updatedTs = this.now()
    this.listener.book(order.ticker, order.book, order.price, -left)
    this.changed(order)
    return left
  }

  private print(
    ticker: string,
    taker: Side,
    price: Price,
    qty: Qty,
    block = false
  ): void {
    const ts = this.now()
    const id = this.id("trade")
    const print = { id, ticker, ts, price, qty, taker, block }
    this.prints.push(print)
    this.listener.print(print)
  }

  private changed(order: MockOrder): void {
    this.listener.order(order)
    this.remember()
  }

  private remember(): void {
    const { fills, cash, elsewhere } = this
    const orders = [...this.orders.values()]
    const positions = [...this.positions.values()]
    const ts = this.now()
    this.history.push(
      structuredClone({ ts, orders, fills, positions, cash, elsewhere })
    )
    // Nobody asks for anything older than a few minutes.
    if (this.history.length > 500) this.history.shift()
  }

  private id(kind: string): string {
    return `${kind}-${++this.lastId}`
  }
}

const EMPTY = { orders: [], fills: [], positions: [] }

const other = (side: BookSide): BookSide => (side === "bid" ? "ask" : "bid")

/** Whether an order at its price would trade with someone at `level`. */
const crosses = (
  { book, price }: Pick<NewOrder, "book" | "price">,
  level: Price
): boolean => (book === "bid" ? level <= price : level >= price)

/** Adds a trade to a position and returns what it did to our money, before fees. */
function addTrade(
  position: Position,
  book: BookSide,
  price: Price,
  qty: Qty
): Micros {
  const direction = book === "bid" ? 1 : -1
  const held = position.qty
  const closing =
    Math.sign(held) === -direction ? Math.min(Math.abs(held), qty) : 0
  const opening = qty - closing
  // Offering YES at 60 cents without holding any is buying NO at 40.
  const each = book === "bid" ? price : PRICE_ONE - price
  const proceeds = closing * (PRICE_ONE - each)
  const basis =
    closing === 0 ? 0 : Math.round((position.cost * closing) / Math.abs(held))
  position.qty = held + direction * qty
  position.cost += opening * each - basis
  position.realized += proceeds - basis
  return proceeds - opening * each
}
