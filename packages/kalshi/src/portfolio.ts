/**
 * Our own account over REST: orders, fills, positions, money and order groups, on
 * one of Kalshi's exchanges and in one subaccount. It passes on what Kalshi says
 * and decides nothing. Like `rest.ts` it holds no key itself, but every call here
 * needs a signature.
 */
import { CONTRACT, formatQtyWire } from "@ktrader/core"
import type {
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
  readMoney,
  readNumber,
  readRows,
  readText,
  readTime,
} from "./wire"
import type { Row } from "./wire"

/**
 * The exchange that lists Kalshi's crypto markets. Only for books that name none: they
 * were kept before a bot could go to another one. Everything else goes by
 * `MarketSpec.shard` of the market.
 */
export const CRYPTO_SHARD = 2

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
   * Cash of our subaccount on Kalshi's other exchanges. No order here can use it:
   * Kalshi takes only what lies on the exchange of the order's market.
   */
  async cashElsewhere(): Promise<Micros> {
    const body = await this.rest.read("/portfolio/subaccounts/balances")
    return readRows(body, "subaccount_balances")
      .filter(
        (row) =>
          readNumber(row, "subaccount_number") === this.subaccount &&
          readNumber(row, "exchange_index") !== this.shard
      )
      .reduce((sum, row) => sum + readMoney(row, "balance"), 0)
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
        contracts_limit_fp: formatQtyWire(contracts * CONTRACT),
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
