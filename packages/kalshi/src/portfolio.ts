/**
 * Our own account over REST: orders, fills, positions, money and order groups, on
 * one of Kalshi's exchanges and in one subaccount. It passes on what Kalshi says
 * and decides nothing. Like `rest.ts` it holds no key itself, but every call here
 * needs a signature.
 */
import { formatQtyWire, qtyFromContracts } from "@ktrader/core"
import type {
  CashMover,
  CashSplit,
  CashTransfer,
  KalshiAccount,
  Micros,
  Order,
  OrderRequest,
  Position,
} from "@ktrader/core"

import { wait } from "./budget"
import {
  groupFrom,
  newOrderBody,
  positionFrom,
  renewalBody,
} from "./order-wire"
import type { OrderGroup } from "./order-wire"
import { isOk, KalshiError, worthRetrying } from "./rest"
import type { Answer, Call, KalshiRest } from "./rest"
import {
  asRow,
  optional,
  readMoney,
  readNumber,
  readRows,
  readSeconds,
  readText,
  readTime,
  WireError,
} from "./wire"
import type { Row } from "./wire"

/**
 * The exchange that lists Kalshi's crypto markets. Only for books that name none: they
 * were kept before a bot could go to another one. Everything else goes by
 * `MarketSpec.shard` of the market.
 */
export const CRYPTO_SHARD = 2

const TRANSFERS = "/portfolio/intra_exchange_instance_transfers"
/** Kalshi's name for the account that trades event contracts. Its other one is for perpetuals. */
const EVENTS = "event_contract"

/** Up to when Kalshi's lists of our orders and fills are complete, by Kalshi's own clock and in its own words approximately. */
export const listsCompleteUntil = async (rest: KalshiRest): Promise<number> =>
  readTime(await rest.read("/exchange/user_data_timestamp"), "as_of_time")

/** Orders of a subaccount from `fromTs` on, on every exchange of Kalshi, for whoever does not know where an order went. The newest come first. */
export const ordersEverywhere = (
  rest: KalshiRest,
  subaccount: number,
  fromTs: number
): Promise<Row[]> =>
  rest.list("/portfolio/orders", "orders", {
    query: { subaccount, limit: 1_000, min_ts: Math.floor(fromTs / 1_000) },
  })

export class Portfolio {
  /** Left out, Kalshi would mean exchange 0 when writing and all subaccounts when reading. */
  private readonly place: { exchange_index: number; subaccount: number }

  constructor(
    private readonly rest: KalshiRest,
    /** Kalshi runs several exchanges side by side: `MarketSpec.shard`. */
    private readonly shard: number,
    /** 0 is the main account. */
    private readonly subaccount: number
  ) {
    this.place = { exchange_index: shard, subaccount }
  }

  /** Sends an order, once. */
  create(request: OrderRequest, groupId: string | null): Promise<Answer> {
    const { shard, subaccount } = this
    return this.rest.send({
      method: "POST",
      path: "/portfolio/events/orders",
      body: newOrderBody(request, { shard, subaccount, groupId }),
    })
  }

  /** Moves the time at which a waiting order ends by itself. */
  renew(orderId: string, order: Order, expiresTs: number): Promise<Answer> {
    return this.rest.send({
      method: "POST",
      path: "/portfolio/events/orders/{order_id}/amend",
      params: { order_id: orderId },
      query: { subaccount: this.subaccount },
      body: renewalBody(order, expiresTs, this.shard),
    })
  }

  cancel(orderId: string, ticker: string): Promise<Answer> {
    return this.insist({
      method: "DELETE",
      path: "/portfolio/events/orders/{order_id}",
      params: { order_id: orderId },
      query: { ...this.place, market_ticker: ticker },
    })
  }

  /** Orders from `fromTs` on, or those that wait in a book. The newest come first. `ordersEverywhere` has those on the other exchanges too. */
  orders(filter: { fromTs?: number; status?: "resting" }): Promise<Row[]> {
    const { fromTs, status } = filter
    const min_ts = fromTs === undefined ? null : Math.floor(fromTs / 1_000)
    return this.rest.list("/portfolio/orders", "orders", {
      query: { ...this.place, limit: 1_000, min_ts, status },
    })
  }

  async order(orderId: string): Promise<Row> {
    const body = await this.rest.read("/portfolio/orders/{order_id}", {
      params: { order_id: orderId },
    })
    return asRow(body.order, "order")
  }

  /**
   * How many contracts wait ahead of an order at its price. One try, and none at all while
   * fewer than `spare` tokens of the rate limit would be left.
   */
  queuePosition(
    orderId: string,
    { spare, timeoutMs }: { spare: number; timeoutMs: number }
  ): Promise<Answer> {
    return this.rest.send({
      method: "GET",
      path: "/portfolio/orders/{order_id}/queue_position",
      params: { order_id: orderId },
      spare,
      timeoutMs,
    })
  }

  fills(filter: { orderId?: string; ticker?: string }): Promise<Row[]> {
    const { orderId, ticker } = filter
    return this.rest.list("/portfolio/fills", "fills", {
      query: { ...this.place, limit: 1_000, order_id: orderId, ticker },
    })
  }

  /** What is held on markets that have not settled yet. */
  async positions(ticker?: string): Promise<Position[]> {
    const rows = await this.rest.list(
      "/portfolio/positions",
      "market_positions",
      {
        query: {
          ...this.place,
          limit: 1_000,
          count_filter: "position",
          ticker,
        },
      }
    )
    return rows.map(positionFrom)
  }

  async balance(): Promise<Micros> {
    const body = await this.rest.read("/portfolio/balance", {
      query: this.place,
    })
    return readMoney(body, "balance_dollars")
  }

  /**
   * The cash of our subaccount on each of Kalshi's exchanges. An order here can only use
   * what lies on the exchange of its market.
   */
  async cashSplit(): Promise<CashSplit> {
    const body = await this.rest.read("/portfolio/subaccounts/balances")
    const places = readRows(body, "subaccount_balances")
      .filter((row) => readNumber(row, "subaccount_number") === this.subaccount)
      .map((row) => ({
        shard: readNumber(row, "exchange_index"),
        cash: readMoney(row, "balance"),
        changedTs: readSeconds(row, "updated_ts"),
      }))
    const isHere = ({ shard }: { shard: number }): boolean =>
      shard === this.shard
    return {
      here: places.find(isHere)?.cash ?? 0,
      elsewhere: places.filter((place) => !isHere(place)),
    }
  }

  /** The newest hundred moves of cash between Kalshi's exchanges, the newest first. Those to and from the account for perpetuals are none. */
  async transfers(): Promise<CashTransfer[]> {
    const body = await this.rest.read(TRANSFERS, { query: { limit: 100 } })
    return readRows(body, "transfers")
      .filter((row) =>
        ["source", "destination"].every((end) => readText(row, end) === EVENTS)
      )
      .map(transferFrom)
  }

  /**
   * Moves cash of the main account from another of Kalshi's exchanges to this one:
   * https://docs.kalshi.com/api-reference/portfolio/intra-account-transfer. Both ends
   * are named here and nowhere else, so nothing that calls this can send money to
   * another place. In a numbered subaccount Kalshi takes no `client_transfer_id`, so a
   * lost answer could move the money twice there: that one is turned away. So is this
   * exchange as the source: Kalshi reads that as a move between subaccounts.
   */
  async bring({
    clientId,
    from,
    amount,
  }: Parameters<CashMover["bring"]>[0]): Promise<string | null> {
    if (this.subaccount !== 0 || from === this.shard)
      throw new Error("Cash moves between the exchanges of the main account.")
    const answer = await this.rest.send({
      method: "POST",
      path: "/portfolio/intra_exchange_instance_transfer",
      body: {
        client_transfer_id: clientId,
        source: EVENTS,
        destination: EVENTS,
        source_exchange_shard: from,
        destination_exchange_shard: this.shard,
        // In hundredths of a cent.
        amount: Math.floor(amount / 100),
      },
    })
    // 409: Kalshi took one with this name in before.
    if (isOk(answer) || answer.status === 409) return null
    if (worthRetrying(answer))
      throw new KalshiError(answer.message, answer.status, answer.code)
    return answer.status === 403
      ? `The bot's key may not move cash: at Kalshi it needs the scope "write" or "write::transfer". ${answer.message}`
      : answer.message
  }

  /** The accounts that the key may use, by number. A key that is locked to one is shown only that one. `cash` is what lies on our exchange. */
  async accounts(): Promise<KalshiAccount[]> {
    const body = await this.rest.read("/portfolio/subaccounts/balances")
    const accounts = new Map<number, KalshiAccount>()
    // Kalshi has a row for each exchange that an account is on.
    for (const row of readRows(body, "subaccount_balances")) {
      const subaccount = readNumber(row, "subaccount_number")
      const account = accounts.get(subaccount) ?? {
        subaccount,
        cash: 0,
        cashElsewhere: 0,
      }
      const isHere = readNumber(row, "exchange_index") === this.shard
      account[isHere ? "cash" : "cashElsewhere"] += readMoney(row, "balance")
      accounts.set(subaccount, account)
    }
    return [...accounts.values()].sort((a, b) => a.subaccount - b.subaccount)
  }

  asOf(): Promise<number> {
    return listsCompleteUntil(this.rest)
  }

  async groups(): Promise<OrderGroup[]> {
    const { subaccount, shard } = this
    const rows = await this.rest.list(
      "/portfolio/order_groups",
      "order_groups",
      {
        query: { subaccount },
      }
    )
    return rows
      .map(groupFrom)
      .filter((group) => (group.shard ?? shard) === shard)
  }

  /** Makes a group that Kalshi trips when more than `contracts` fill within 15 seconds. An urgent one does not wait for the budget. */
  async createGroup(contracts: number, urgent = false): Promise<string> {
    // A group whose answer got lost holds no order and does no harm, so it is simply asked for again.
    const answer = await this.insist({
      method: "POST",
      path: "/portfolio/order_groups/create",
      body: {
        ...this.place,
        contracts_limit_fp: formatQtyWire(qtyFromContracts(contracts)),
      },
      urgent,
    })
    return readText(asRow(accepted(answer).body, "group"), "order_group_id")
  }

  /** Cancels every order in a group and turns away new ones. */
  async tripGroup(id: string): Promise<void> {
    // Without a JSON body Kalshi answers 400 `invalid_content_type`, and the group stays open.
    accepted(await this.changeGroup("PUT", "/trigger", id, {}))
  }

  /** Cancels every order in a group and removes it. */
  async deleteGroup(id: string): Promise<void> {
    const answer = await this.changeGroup("DELETE", "", id)
    if (answer.status !== 404) accepted(answer)
  }

  private changeGroup(
    method: "PUT" | "DELETE",
    action: string,
    id: string,
    body?: Call["body"]
  ): Promise<Answer> {
    return this.insist({
      method,
      path: `/portfolio/order_groups/{order_group_id}${action}`,
      params: { order_group_id: id },
      query: this.place,
      ...(body !== undefined && { body }),
    })
  }

  /** For requests that do no harm when they arrive twice. Those that end something do not wait for the budget, unless the call says otherwise. */
  private async insist(call: Call): Promise<Answer> {
    for (let attempt = 1; ; attempt++) {
      const answer = await this.rest.send({ urgent: true, ...call })
      if (attempt === 3 || !worthRetrying(answer)) return answer
      await wait(250 * attempt ** 2)
    }
  }
}

function accepted(answer: Answer): Answer {
  if (isOk(answer)) return answer
  throw new KalshiError(answer.message, answer.status, answer.code)
}

function transferFrom(row: Row): CashTransfer {
  const status = readText(row, "status")
  if (status !== "pending" && status !== "complete" && status !== "failed")
    throw new WireError(`A transfer has the unknown status "${status}".`)
  return {
    id: readText(row, "transfer_id"),
    clientId: optional(readText, row, "client_transfer_id"),
    from: readNumber(row, "source_exchange_shard"),
    to: readNumber(row, "destination_exchange_shard"),
    amount: readMoney(row, "amount"),
    status,
    createdTs: readSeconds(row, "created_ts"),
  }
}
