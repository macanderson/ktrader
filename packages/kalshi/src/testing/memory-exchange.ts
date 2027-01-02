/**
 * A small exchange in memory, for tests: order books, orders, fills, positions,
 * money and order groups, following Kalshi's documented rules. No network. Our
 * own orders stand last in the queue at their price, so tests never fill too easily.
 *
 * Kalshi runs several exchanges side by side. A market is on the one that its
 * `shard` names, and an order there spends the money that lies there.
 */
import {
  CONTRACT,
  isValidPrice,
  paidFor,
  PRICE_ONE,
  tradeFee,
} from "@ktrader/core"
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
  /** Whose money and position it is. The main account's when left out. */
  subaccount?: number
  /**
   * Which order ends when this one meets another of the same account, whatever
   * subaccount that one is in: this newer one, or with "maker" the one that waits.
   * The newer one when left out.
   */
  selfTrade?: "taker" | "maker"
}

export interface MockOrder extends NewOrder {
  subaccount: number
  /** The exchange of its market. */
  shard: number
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
  order: Pick<
    MockOrder,
    "orderId" | "clientId" | "ticker" | "book" | "subaccount" | "shard"
  >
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
  /** It takes orders of this exchange only. */
  shard: number
  subaccount: number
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

/** What one subaccount looked like at one moment. */
export interface AccountView {
  ts: number
  orders: MockOrder[]
  fills: MockFill[]
  positions: Position[]
  /** By exchange. */
  money: Map<number, Micros>
  /** By exchange: when that money last changed. Without an entry, before the test began. */
  changed: Map<number, number>
  /** The part of it on `CRYPTO_EXCHANGE`. */
  cash: Micros
  /** The part of it on `MAIN_EXCHANGE`. */
  elsewhere: Micros
}

/** Kalshi's exchanges by number: the main one, and the one that lists the crypto markets. A test lists markets on another one by their `shard`. */
export const MAIN_EXCHANGE = 0
export const CRYPTO_EXCHANGE = 2
/** The subaccount that every account has, and that Kalshi's app trades in. */
export const MAIN_ACCOUNT = 0

/** What one subaccount has of its own. */
interface Wallet {
  /** By exchange. One that is missing never had any, and Kalshi refuses an order there with another code. */
  money: Map<number, Micros>
  changed: Map<number, number>
  positions: Map<string, Position>
}

/** All subaccounts at one moment. */
interface Past extends Pick<AccountView, "ts" | "orders" | "fills"> {
  wallets: Map<number, Pick<AccountView, "money" | "changed" | "positions">>
}

/** Money that moves from one of Kalshi's exchanges to another, inside one subaccount. */
export interface MockTransfer {
  id: string
  subaccount: number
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

/** What a subaccount held when a market was settled, and what it got for it. */
export interface MockSettlement {
  ticker: string
  shard: number
  subaccount: number
  result: Ending
  /** Below zero for contracts of NO. */
  qty: Qty
  cost: Micros
  paid: Micros
  fees: Micros
  ts: number
}

type Levels = Map<Price, Qty>

export class MemoryExchange {
  readonly markets = new Map<string, MarketSpec>()
  /** When a market was settled, by ticker. */
  readonly settledAt = new Map<string, number>()
  /** The markets that take whole contracts only. Nothing in a market's answer names them: an order learns it from its refusal. */
  readonly wholeOnly = new Set<string>()
  readonly prints: Print[] = []
  readonly groups = new Map<string, MockGroup>()
  /** `trading`: cancels still work. `exchange`: nothing does. */
  paused: "trading" | "exchange" | null = null
  /** What becomes of a transfer that is asked for from now on. */
  transferring: MockTransfer["status"] = "complete"
  readonly transfers: MockTransfer[] = []
  readonly payments: MockPayment[] = []
  readonly settlements: MockSettlement[] = []

  private readonly others = new Map<string, Record<BookSide, Levels>>()
  private readonly orders = new Map<string, MockOrder>()
  private readonly fills: MockFill[] = []
  private readonly wallets = new Map<number, Wallet>([
    [MAIN_ACCOUNT, walletWith(1_000_000_000, 0)],
  ])
  private readonly history: Past[] = []
  private lastId = 0

  constructor(
    private readonly listener: ExchangeListener,
    private readonly now: () => number,
    /** Fills in one group are counted over this long. Kalshi uses 15 seconds, 3 on demo. */
    private readonly groupWindowMs: number
  ) {
    this.remember()
  }

  /** The main account's money on `CRYPTO_EXCHANGE`. An order there spends this and nothing else. */
  get cash(): Micros {
    return this.wallet(MAIN_ACCOUNT).money.get(CRYPTO_EXCHANGE) ?? 0
  }
  set cash(amount: Micros) {
    this.wallet(MAIN_ACCOUNT).money.set(CRYPTO_EXCHANGE, amount)
  }

  /** The main account's money on `MAIN_EXCHANGE`. */
  get elsewhere(): Micros {
    return this.wallet(MAIN_ACCOUNT).money.get(MAIN_EXCHANGE) ?? 0
  }
  set elsewhere(amount: Micros) {
    this.wallet(MAIN_ACCOUNT).money.set(MAIN_EXCHANGE, amount)
  }

  /** The exchanges that matter here, by number: the two named above, and every one that a market is on. */
  exchanges(): number[] {
    const shards = [...this.markets.values()].map(({ shard }) => shard)
    return [...new Set([MAIN_EXCHANGE, CRYPTO_EXCHANGE, ...shards])].sort(
      (a, b) => a - b
    )
  }

  /** The owner makes a numbered subaccount and moves money into it. */
  openSubaccount(
    subaccount: number,
    cash: Micros,
    elsewhere: Micros = 0
  ): void {
    this.wallets.set(subaccount, walletWith(cash, elsewhere))
    this.remember()
  }

  /** The number of every subaccount, the main account first. */
  subaccounts(): number[] {
    return [...this.wallets.keys()]
  }

  private wallet(subaccount: number): Wallet {
    const wallet = this.wallets.get(subaccount)
    // Kalshi's documentation does not name the code for this.
    if (!wallet) throw new Refusal(404, "subaccount_not_found")
    return wallet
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
    const { ticker, book, price, subaccount = MAIN_ACCOUNT } = input
    const wallet = this.wallet(subaccount)
    const market = this.markets.get(ticker)
    if (!market) throw new Refusal(404, "market_not_found")
    const now = this.now()
    if (now < market.openTs || now >= market.closeTs)
      throw new Refusal(409, "market_inactive")
    if (this.paused) throw new Refusal(409, `${this.paused}_is_paused`)
    // An id has to be new in its subaccount only.
    if (
      this.resting().some(
        (one) =>
          one.clientId === input.clientId && one.subaccount === subaccount
      )
    )
      throw new Refusal(409, "order_already_exists")
    this.checkForm(input, market)
    const group = input.groupId === null ? null : this.group(input.groupId)
    if (group && group.subaccount !== subaccount)
      throw new Refusal(404, "not_found")
    const { shard } = market
    if (group && group.shard !== shard)
      throw new Refusal(404, "order_group_not_found")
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
    const cash = wallet.money.get(shard)
    if (opening > 0 && cash === undefined)
      throw new Refusal(404, "insufficient_shard_balance")
    // Kalshi's documentation does not say what it holds back for an order. The harder case: the worst price and the fee at it.
    const held = each * opening + tradeFee(each, opening, market.fees, "taker")
    if (opening > 0 && held > (cash ?? 0))
      throw new Refusal(400, "insufficient_balance")

    const order: MockOrder = {
      ...input,
      subaccount,
      shard,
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
    const step = this.wholeOnly.has(market.ticker) ? CONTRACT : 1
    if (!Number.isInteger(qty / step) || qty <= 0)
      throw new Refusal(400, "invalid_order_size")
  }

  /** Returns how many contracts were still waiting. With a subaccount, Kalshi finds an order of that one only. */
  cancel(orderId: string, subaccount?: number): Qty {
    this.expire()
    if (this.paused === "exchange") throw new Refusal(409, "exchange_is_paused")
    return this.drop(this.waiting(orderId, subaccount))
  }

  /** Contracts at the same price that trade before an order. Kalshi goes on answering for one that waits no more, so this does too. */
  aheadOf(orderId: string): Qty {
    const order = this.orders.get(orderId)
    if (!order) throw new Refusal(404, "not_found")
    const { ticker, book, price } = order
    // Our own orders stand behind everyone else's, the oldest first.
    const own = this.resting(ticker, book)
    const at = own.indexOf(order)
    return own
      .slice(0, at < 0 ? own.length : at)
      .filter((one) => one.price === price)
      .reduce(
        (sum, { qty, filled }) => sum + qty - filled,
        this.side(ticker, book).get(price) ?? 0
      )
  }

  /** The exchange that an order is on. Null for an order that nobody placed. */
  shardOf(orderId: string): number | null {
    return this.orders.get(orderId)?.shard ?? null
  }

  private waiting(orderId: string, subaccount?: number): MockOrder {
    const order = this.orders.get(orderId)
    if (order?.status !== "resting") throw new Refusal(404, "not_found")
    if (subaccount !== undefined && order.subaccount !== subaccount)
      throw new Refusal(404, "not_found")
    return order
  }

  /** Moves the expiry of a waiting order. Price and full size have to be repeated. */
  renew(
    orderId: string,
    { price, qty, expiresTs }: Pick<MockOrder, "price" | "qty" | "expiresTs">,
    subaccount?: number
  ): MockOrder {
    this.expire()
    if (this.paused) throw new Refusal(409, `${this.paused}_is_paused`)
    const order = this.waiting(orderId, subaccount)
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
    this.settledAt.set(ticker, this.now())
    for (const [subaccount, wallet] of this.wallets) {
      const position = wallet.positions.get(ticker)
      if (!position) continue
      const { qty, cost, fees } = position
      const paid = Math.abs(qty) * paidFor(qty > 0 ? "yes" : "no", result)
      this.add(wallet, market.shard, paid)
      const { shard } = market
      const ts = this.now()
      this.settlements.push({
        ...{ ticker, shard, subaccount, result },
        ...{ qty, cost, paid, fees, ts },
      })
      wallet.positions.delete(ticker)
      this.remember()
    }
  }

  createGroup(
    limit: Qty,
    shard: number = CRYPTO_EXCHANGE,
    subaccount: number = MAIN_ACCOUNT
  ): MockGroup {
    const id = this.id("group")
    const group = { id, shard, subaccount, limit, tripped: false, recent: [] }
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

  /** The account as a test wants it before anything happens: so much on `CRYPTO_EXCHANGE`, so much on `MAIN_EXCHANGE`. */
  open(cash: Micros, elsewhere: Micros = 0): void {
    this.cash = cash
    this.elsewhere = elsewhere
    this.remember()
  }

  /** Somebody pays money in, or takes some out when it is below zero. */
  deposit(amount: Micros, shard: number = CRYPTO_EXCHANGE): void {
    this.add(this.wallet(MAIN_ACCOUNT), shard, amount)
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
   * Moves money from one exchange to another. A transfer that waits has left
   * where it came from and has not arrived yet.
   */
  transfer(
    input: Pick<MockTransfer, "clientId" | "from" | "to" | "amount"> &
      Partial<Pick<MockTransfer, "subaccount">>
  ): MockTransfer {
    const { clientId, from, to, amount, subaccount = MAIN_ACCOUNT } = input
    const wallet = this.wallet(subaccount)
    const known = this.exchanges()
    if (!known.includes(from) || !known.includes(to) || from === to)
      throw new Refusal(400, "invalid_parameters", "exchange shard")
    if (!Number.isSafeInteger(amount) || amount <= 0)
      throw new Refusal(400, "invalid_parameters", "amount")
    const isRepeat = this.transfers.some(
      (one) =>
        clientId !== null && one.clientId === clientId && one.from === from
    )
    if (isRepeat) throw new Refusal(409, "transfer_already_exists")
    if (amount > (wallet.money.get(from) ?? 0))
      throw new Refusal(400, "insufficient_balance")
    const transfer: MockTransfer = {
      id: this.id("transfer"),
      subaccount,
      clientId,
      from,
      to,
      amount,
      status: this.transferring,
      createdTs: this.now(),
    }
    this.transfers.push(transfer)
    if (transfer.status !== "failed") this.add(wallet, from, -amount)
    if (transfer.status === "complete") this.add(wallet, to, amount)
    this.remember()
    return transfer
  }

  /** Every transfer that waits arrives. */
  finishTransfers(): void {
    for (const transfer of this.transfers) {
      if (transfer.status !== "pending") continue
      transfer.status = "complete"
      this.add(this.wallet(transfer.subaccount), transfer.to, transfer.amount)
    }
    this.remember()
  }

  /**
   * One subaccount as it was `lagMs` ago. Kalshi's reads can trail behind its own
   * answers. With null, the orders and fills are those of every subaccount, and the
   * money and the positions are the main account's.
   */
  account(
    lagMs: number,
    subaccount: number | null = MAIN_ACCOUNT
  ): AccountView {
    this.expire()
    const ts = this.now() - lagMs
    const past = this.history.filter((one) => one.ts <= ts).at(-1)
    const number = subaccount ?? MAIN_ACCOUNT
    const { money, changed, positions } = past?.wallets.get(number) ?? {
      ...structuredClone(this.wallet(number)),
      positions: [],
    }
    const isAsked = (one: { subaccount: number }): boolean =>
      subaccount === null || one.subaccount === subaccount
    return {
      positions,
      money,
      changed,
      cash: money.get(CRYPTO_EXCHANGE) ?? 0,
      elsewhere: money.get(MAIN_EXCHANGE) ?? 0,
      ts,
      orders: past?.orders.filter(isAsked) ?? [],
      fills: past?.fills.filter(({ order }) => isAsked(order)) ?? [],
    }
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
      // The rest of this level is our own, in whatever subaccount. Kalshi ends one of the two instead of trading with ourselves, and the newer one says which.
      if (order.filled < qty && there > theirs) {
        if (order.selfTrade !== "maker") {
          order.status = "canceled"
          return
        }
        for (const own of this.resting(ticker, side))
          if (own.price === level) this.drop(own)
      }
    }
  }

  private fill(order: MockOrder, price: Price, qty: Qty, maker: boolean): void {
    const spec = this.markets.get(order.ticker)
    if (!spec) return
    const role = maker ? "maker" : "taker"
    const fee = tradeFee(price, qty, spec.fees, role)
    const wallet = this.wallet(order.subaccount)
    const position = wallet.positions.get(order.ticker) ?? {
      ticker: order.ticker,
      qty: 0,
      cost: 0,
      realized: 0,
      fees: 0,
    }
    wallet.positions.set(order.ticker, position)
    this.add(
      wallet,
      order.shard,
      addTrade(position, order.book, price, qty) - fee
    )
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
  private closable({
    ticker,
    book,
    qty,
    subaccount = MAIN_ACCOUNT,
  }: NewOrder): Qty {
    const held = this.wallet(subaccount).positions.get(ticker)?.qty ?? 0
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

  private add({ money, changed }: Wallet, shard: number, amount: Micros): void {
    money.set(shard, (money.get(shard) ?? 0) + amount)
    changed.set(shard, this.now())
  }

  private remember(): void {
    const { fills } = this
    const orders = [...this.orders.values()]
    const wallets: Past["wallets"] = new Map()
    for (const [subaccount, { positions, ...wallet }] of this.wallets)
      wallets.set(subaccount, { ...wallet, positions: [...positions.values()] })
    const ts = this.now()
    this.history.push(structuredClone({ ts, orders, fills, wallets }))
    // Nobody asks for anything older than a few minutes.
    if (this.history.length > 500) this.history.shift()
  }

  private id(kind: string): string {
    return `${kind}-${++this.lastId}`
  }
}

const walletWith = (cash: Micros, elsewhere: Micros): Wallet => ({
  money: new Map([
    [MAIN_EXCHANGE, elsewhere],
    [CRYPTO_EXCHANGE, cash],
  ]),
  changed: new Map(),
  positions: new Map(),
})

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
