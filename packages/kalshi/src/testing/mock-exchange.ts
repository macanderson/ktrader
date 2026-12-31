/**
 * A stand-in for Kalshi on this machine, for tests: the same REST paths and the
 * same socket protocol, with faults on demand. It is built from Kalshi's
 * documentation, so it shows that our code keeps to the documentation, not that
 * Kalshi does. Where the documentation is silent it takes the harder case.
 * Server only.
 */
import {
  constants,
  createPublicKey,
  generateKeyPairSync,
  verify,
} from "node:crypto"
import type { KeyObject } from "node:crypto"
import { createServer } from "node:http"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import type { Duplex } from "node:stream"

import {
  endingOf,
  formatPriceWire,
  formatQtyWire,
  payoutOf,
  PRICE_ONE,
} from "@ktrader/core"
import type { BookSide, Ending, MarketSpec, Micros, Price } from "@ktrader/core"
import { WebSocketServer } from "ws"
import type { WebSocket } from "ws"

import type { KalshiHosts } from "../hosts"
import { SOCKET_SIGN_PATH } from "../sign"
import type { KalshiCredentials } from "../sign"
import {
  optional,
  parseJson,
  readList,
  readNumber,
  readPrice,
  readQty,
  readSeconds,
  readText,
  WireError,
} from "../wire"
import type { Row } from "../wire"
import {
  MAIN_ACCOUNT,
  MAIN_EXCHANGE,
  MemoryExchange,
  Refusal,
} from "./memory-exchange"
import type {
  AccountView,
  MockFill,
  MockGroup,
  MockOrder,
  MockPayment,
  MockSettlement,
  MockTransfer,
} from "./memory-exchange"

const API = "/trade-api/v2"
const SIGNATURE_LIFE = 30_000

export interface MockOptions {
  now?: () => number
  /** Kalshi pings after 10 seconds without a message. */
  pingMs?: number
  /** How far reads of the account trail behind the exchange. */
  readLagMs?: number
  /** Order groups count fills over 15 seconds, 3 on the demo exchange. */
  groupWindowMs?: number
  /** Not documented: whether a market added to a running channel gets its order book without asking. */
  booksOnAdd?: boolean
  /** Channels the key may not read. */
  notAllowed?: readonly string[]
  /** How long the socket takes to answer a command. */
  answerDelayMs?: number
}

/** What goes wrong with a request. */
export type Trouble =
  /** It never arrives. The connection drops. */
  | { kind: "request lost" }
  /** It is carried out, but the connection drops before the answer. */
  | { kind: "answer lost" }
  /** The connection drops at once, and the request is carried out this much later. */
  | { kind: "request late"; ms: number }
  /** It is carried out this much later and then answered. */
  | { kind: "request slow"; ms: number }
  /** It is carried out at once and answered this much later. */
  | { kind: "answer late"; ms: number }
  /** It is not carried out. */
  | { kind: "refused"; status: number; code: string }
  /** It is carried out, but the answer says something else. */
  | { kind: "answer wrong"; status: number; body?: unknown }
  /** The request or its answer waits until the test lets it go. See `hold`. */
  | { kind: "held"; what: Held; arrive: () => void; released: Promise<void> }

export type Held = "request" | "answer"

export interface MockRequest {
  /** "POST /portfolio/events/orders" */
  call: string
  query: Record<string, string>
  body: Row | null
}

interface Answer {
  status: number
  body?: unknown
}

interface Channel {
  sid: number
  seq: number
  /** Empty means every market, except for order books. */
  markets: Set<string>
  yesPrices: boolean
  /** The indexes asked for on the index channel. */
  indexes: Set<string>
}

interface Client {
  socket: WebSocket
  channels: Map<string, Channel>
  lastSid: number
  sentTs: number
}

const CHANNELS = [
  "orderbook_delta",
  "ticker",
  "trade",
  "market_lifecycle_v2",
  "cfbenchmarks_value",
  "fill",
  "user_orders",
  "order_group_updates",
]
const UNNUMBERED = new Set(["ticker", "fill", "user_orders"])

export class MockExchange {
  /** Orders, order books and money. Set books and trade here. */
  readonly floor: MemoryExchange
  /** Everything asked over REST, oldest first. */
  readonly requests: MockRequest[] = []
  /** Every request that the exchange itself said no to, with its code. Faults that a test asked for are not in it. */
  readonly turnedDown: { call: string; code: string }[] = []
  /** Everything asked over the socket, oldest first. */
  readonly commands: Row[] = []
  /** A key made for this run. */
  readonly credentials: KalshiCredentials
  hosts: KalshiHosts = { read: "", write: "", socket: "" }
  /** Nothing is sent any more, not even a ping or the answer to one. */
  silent = false
  /** Answer the next connection attempts with this status. */
  refuse: number | null = null
  /** Whether the answer to a refused line says what time it is, as Kalshi's does. */
  tellsTime = true
  /** The one subaccount that the key is locked to. Null: it may use them all. */
  lockedTo: number | null = null
  /** Fills from before this moment are only in the archive. */
  archivedBefore = Date.UTC(2026, 0, 1)
  /** Channels whose messages all get lost. */
  readonly muted = new Set<string>()
  /** Whether socket messages say when they were sent. Kalshi calls that optional. */
  saysWhen = true
  /** How long they claim to have been on their way. */
  transitMs = 0
  /** How far reads of the account trail behind the exchange, as Kalshi itself says. */
  lagMs: number
  /** By how much more they trail without Kalshi saying so. */
  hiddenLagMs = 0
  /** How many sockets were opened so far. */
  connections = 0

  private readonly publicKey: KeyObject
  private readonly now: () => number
  private readonly clients = new Set<Client>()
  private readonly troubles: { call: string; trouble: Trouble }[] = []
  private readonly refusals: { action: string; code: number | null }[] = []
  private readonly skips = new Map<string, boolean>()
  private readonly server = createServer((request, response) => {
    void this.serve(request, response)
  })
  /** Answers pings itself, so that it can stop. */
  private readonly sockets = new WebSocketServer({
    noServer: true,
    autoPong: false,
  })
  private timer: NodeJS.Timeout | undefined

  private constructor(private readonly options: MockOptions) {
    this.now = options.now ?? Date.now
    this.lagMs = options.readLagMs ?? 0
    const keys = generateKeyPairSync("ed25519")
    this.publicKey = createPublicKey(keys.privateKey)
    this.credentials = { keyId: "mock-key", privateKey: keys.privateKey }
    this.floor = new MemoryExchange(
      {
        book: (ticker, side, price, delta) => {
          this.sendChange(ticker, side, price, delta)
        },
        print: (print) => {
          this.publish("trade", "trade", tradeRow(print), print.ticker)
          this.sendTicker(print.ticker)
        },
        fill: (fill) => {
          this.publish("fill", "fill", fillMessage(fill), fill.order.ticker)
        },
        order: (order) => {
          this.publish(
            "user_orders",
            "user_order",
            orderMessage(order),
            order.ticker
          )
        },
        group: (group, event) => {
          this.publish("order_group_updates", "order_group_updates", {
            event_type: event,
            order_group_id: group.id,
            contracts_limit_fp: formatQtyWire(group.limit),
            ts_ms: this.now(),
          })
        },
      },
      this.now,
      options.groupWindowMs ?? 15_000
    )
    this.server.on("upgrade", (request, socket, head) => {
      this.upgrade(request, socket, head)
    })
  }

  static async start(options: MockOptions = {}): Promise<MockExchange> {
    const exchange = new MockExchange(options)
    await new Promise<void>((resolve) => {
      exchange.server.listen(0, "127.0.0.1", resolve)
    })
    const { port } = exchange.server.address() as AddressInfo
    const base = `http://127.0.0.1:${port}${API}`
    const socket = `ws://127.0.0.1:${port}${SOCKET_SIGN_PATH}`
    exchange.hosts = { read: base, write: base, socket }
    const pingMs = options.pingMs ?? 10_000
    exchange.timer = setInterval(
      () => {
        exchange.floor.expire()
        exchange.ping(pingMs)
      },
      Math.min(50, pingMs / 2)
    )
    return exchange
  }

  async stop(): Promise<void> {
    clearInterval(this.timer)
    this.disconnect()
    this.server.closeAllConnections()
    await new Promise((resolve) => this.server.close(resolve))
  }

  /** Something goes wrong with the next request that starts with `call`, such as "POST /portfolio/events/orders". */
  trouble(call: string, trouble: Trouble, times = 1): void {
    for (let i = 0; i < times; i++) this.troubles.push({ call, trouble })
  }

  /**
   * Keeps the next request that starts with `call` waiting, either before it is
   * carried out or before it is answered. For tests that force an order of events.
   */
  hold(
    call: string,
    what: Held
  ): { arrived: Promise<void>; release: () => void } {
    let arrive = (): void => undefined
    let release = (): void => undefined
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve
    })
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    this.trouble(call, { kind: "held", what, arrive, released })
    return { arrived, release }
  }

  /** The next command of this kind gets an error, such as 27 for "too fast", or with null no answer at all. */
  refuseCommand(action: string, code: number | null): void {
    this.refusals.push({ action, code })
  }

  /** The next message on a channel is lost. When it was not even counted, the numbering does not show it. */
  skip(channel: string, counted = true): void {
    this.skips.set(channel, counted)
  }

  /** Cuts every connection without a goodbye. */
  disconnect(): void {
    for (const { socket } of this.clients) socket.terminate()
  }

  /** Kalshi gives up on a channel whose reader is too slow. The connection stays. */
  endChannel(name: string, goodbye = true): void {
    for (const client of this.clients) {
      const channel = client.channels.get(name)
      if (!channel) continue
      const { sid } = channel
      const msg = { code: 25, msg: "Subscription buffer overflow" }
      this.send(client, { type: "error", sid, msg })
      if (goodbye) this.close(client, name, undefined)
      else client.channels.delete(name)
    }
  }

  /**
   * A reading of the Bitcoin index, or of another coin's when `id` names it. Like
   * Kalshi, it goes only to those who asked for that index. `asked` is the name they
   * asked for, when the reading comes under another one.
   */
  index(
    value: number,
    ts = this.now(),
    id = "BRTI",
    decimals = 2,
    asked = id
  ): void {
    const msg = {
      index_id: id,
      received_at: new Date(this.now()).toISOString(),
      data: JSON.stringify({
        type: "value",
        id,
        time: ts,
        value: value.toFixed(decimals),
      }),
    }
    for (const client of this.clients)
      if (client.channels.get("cfbenchmarks_value")?.indexes.has(asked))
        this.deliver(client, "cfbenchmarks_value", "cfbenchmarks_value", msg)
  }

  /** News about a market, in Kalshi's words: { event_type: "metadata_updated", market_ticker, ... }. */
  announce(msg: Row, type = "market_lifecycle_v2"): void {
    this.publish("market_lifecycle_v2", type, msg)
  }

  /** A number settles the market at that value between yes and no: what one YES contract pays. */
  settle(ticker: string, result: Ending): void {
    this.floor.settle(ticker, result)
    const news = { market_ticker: ticker, result: resultWire(result) }
    this.announce({
      event_type: "determined",
      ...news,
      settlement_value: formatPriceWire(payoutOf(result)),
    })
    // Kalshi sends an empty book and then drops the market from the channel without a word.
    for (const client of this.clients) {
      const channel = client.channels.get("orderbook_delta")
      if (!channel?.markets.has(ticker)) continue
      this.deliver(client, "orderbook_delta", "orderbook_snapshot", {
        market_ticker: ticker,
      })
      channel.markets.delete(ticker)
    }
    this.announce({ event_type: "settled", ...news })
  }

  // REST

  private async serve(
    request: IncomingMessage,
    response: ServerResponse
  ): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const text = Buffer.concat(chunks).toString("utf8")
    const url = new URL(request.url ?? "/", "http://mock")
    const path = url.pathname.replace(API, "")
    const call = `${request.method ?? "GET"} ${path}`

    const found = this.troubles.findIndex((entry) =>
      call.startsWith(entry.call)
    )
    const trouble = this.troubles.splice(found, found < 0 ? 0 : 1)[0]?.trouble
    const carryOut = (): Answer => this.answer(request, call, url, text)
    const hangUp = (): void => {
      response.destroy()
    }
    switch (trouble?.kind) {
      case "request lost":
        hangUp()
        return
      case "request late":
        hangUp()
        setTimeout(carryOut, trouble.ms)
        return
      case "request slow":
        setTimeout(() => {
          reply(response, carryOut())
        }, trouble.ms)
        return
      case "answer lost":
        carryOut()
        hangUp()
        return
      case "refused":
        reply(response, refusal(trouble.status, trouble.code))
        return
      case "answer wrong":
        carryOut()
        reply(response, trouble)
        return
      case "held": {
        const early = trouble.what === "answer" ? carryOut() : null
        trouble.arrive()
        await trouble.released
        reply(response, early ?? carryOut())
        return
      }
      case "answer late": {
        const answer = carryOut()
        setTimeout(() => {
          reply(response, answer)
        }, trouble.ms)
        return
      }
      case undefined:
        reply(response, carryOut())
    }
  }

  private answer(
    request: IncomingMessage,
    call: string,
    url: URL,
    text: string
  ): Answer {
    const query = Object.fromEntries(url.searchParams)
    const body = text === "" ? null : parseJson(text, "body")
    this.requests.push({ call, query, body })
    // Web pages send this header, and Kalshi turns them away.
    if (request.headers.origin !== undefined) return { status: 403 }
    const isPrivate = /^\w+ \/(portfolio|account)/.test(call)
    if (isPrivate || request.headers["kalshi-access-key"] !== undefined) {
      const wrong = this.checkSignature(request, url.pathname)
      if (wrong) return refusal(401, wrong)
    }
    // Kalshi wants JSON in every PUT, also where there is nothing to say.
    const type = request.headers["content-type"]
    if (request.method === "PUT" && !type?.startsWith("application/json"))
      return refusal(400, "invalid_content_type")
    try {
      return this.route(call, url.searchParams, body ?? {})
    } catch (error) {
      if (error instanceof Refusal) {
        this.turnedDown.push({ call, code: error.code })
        return refusal(error.status, error.code, error.details)
      }
      if (error instanceof WireError)
        return refusal(400, "invalid_parameters", error.message)
      throw error
    }
  }

  /** Null when the signature is good, otherwise Kalshi's code for what is wrong. */
  private checkSignature(
    { headers, method = "GET" }: IncomingMessage,
    path: string
  ): string | null {
    const ts = headers["kalshi-access-timestamp"]
    const signature = headers["kalshi-access-signature"]
    if (typeof ts !== "string") return "timestamp_is_missing_from_headers"
    if (typeof signature !== "string")
      return "signature_is_missing_from_headers"
    if (!/^\d+$/.test(ts)) return "header_timestamp_is_invalid"
    if (Math.abs(this.now() - Number(ts)) > SIGNATURE_LIFE)
      return "header_timestamp_expired"
    if (headers["kalshi-access-key"] !== this.credentials.keyId)
      return "authentication_error"
    const signed = Buffer.from(ts + method + path)
    const bytes = Buffer.from(signature, "base64")
    const padding = constants.RSA_PKCS1_PSS_PADDING
    const good =
      this.publicKey.asymmetricKeyType === "ed25519"
        ? verify(null, signed, this.publicKey, bytes)
        : verify("sha256", signed, { key: this.publicKey, padding }, bytes)
    return good ? null : "authentication_error"
  }

  /** The subaccount that a request is about. A locked key means its own, and Kalshi turns it away when it names another. */
  private subaccount(named: number | null): number | null {
    const { lockedTo } = this
    if (lockedTo === null) return named
    if (named !== null && named !== lockedTo)
      throw new Refusal(403, "subaccount_is_restricted_by_API_key")
    return lockedTo
  }

  private route(call: string, query: URLSearchParams, body: Row): Answer {
    const { floor } = this
    const said = query.get("subaccount")
    /** Null when the request names none. Most lists then show all of them, and everything else means the main account. */
    const named = this.subaccount(
      said === null ? optional(readNumber, body, "subaccount") : Number(said)
    )
    const own = named ?? MAIN_ACCOUNT
    const asked = askedExchange(query)
    const parts = call.split("/")
    const id = decodeURIComponent(parts.at(-1) ?? "")
    const ok = (answer: unknown = {}, status = 200): Answer => ({
      status,
      body: answer,
    })
    const lagMs = this.lagMs + this.hiddenLagMs
    const account = (of: number | null = own) => floor.account(lagMs, of)

    switch (call) {
      case "GET /exchange/status":
        return ok(this.statusRow())
      case "GET /exchange/user_data_timestamp":
        return ok({
          as_of_time: new Date(this.now() - this.lagMs).toISOString(),
        })
      case "GET /historical/cutoff":
        return ok({
          market_settled_ts: "2026-01-01T00:00:00Z",
          trades_created_ts: new Date(this.archivedBefore).toISOString(),
        })
      case "GET /markets":
        return ok(page("markets", this.listMarkets(query), query))
      case "GET /markets/orderbooks":
        return ok({
          orderbooks: query.getAll("tickers").map((ticker) => ({
            ticker,
            orderbook_fp: this.bookRow(ticker),
          })),
        })
      case "GET /markets/trades":
        return ok(page("trades", this.listTrades(query), query))
      case "GET /portfolio/balance": {
        const { ts } = account()
        const everyone = floor.subaccounts().map((one) => account(one))
        /** What lies on one exchange, or without one the sum over all of them. */
        const sumOf = (views: AccountView[], shard: number | null): Micros =>
          views
            .flatMap(({ money: lies }) =>
              shard === null ? [...lies.values()] : [lies.get(shard) ?? 0]
            )
            .reduce((sum, amount) => sum + amount, 0)
        // With an exchange and without a subaccount, this is the sum over all subaccounts.
        const here = sumOf(
          named === null && asked !== null ? everyone : [account()],
          asked
        )
        const shown = (amount: Micros): string => money(amount).slice(0, -2)
        return ok({
          balance: Math.floor(here / 10_000),
          balance_dollars: shown(here),
          updated_ts: Math.floor(ts / 1_000),
          // Every exchange, the empty ones too, and always over all subaccounts. So a locked key does not see it.
          ...(this.lockedTo === null && {
            balance_breakdown: [...floor.exchanges(), EMPTY_EXCHANGE].map(
              (shard) => ({
                exchange_index: shard,
                balance: shown(sumOf(everyone, shard)),
              })
            ),
          }),
        })
      }
      case "GET /portfolio/subaccounts/balances":
        return ok({
          subaccount_balances: floor
            .subaccounts()
            .filter((subaccount) => named === null || subaccount === named)
            .flatMap((subaccount) => {
              const { money: lies, changed } = account(subaccount)
              return [...lies].map(([shard, amount]) => ({
                subaccount_number: subaccount,
                exchange_index: shard,
                balance: money(amount).slice(0, -2),
                updated_ts: Math.floor((changed.get(shard) ?? 0) / 1_000),
              }))
            }),
        })
      case "POST /portfolio/intra_exchange_instance_transfer": {
        for (const end of ["source", "destination"])
          if (readText(body, end) !== "event_contract")
            throw new Refusal(400, "invalid_parameters", end)
        const shard = (field: string): number =>
          optional(readNumber, body, field) ?? MAIN_EXCHANGE
        const end = (field: string): number | null =>
          this.subaccount(optional(readNumber, body, field) ?? MAIN_ACCOUNT)
        const subaccount = end("source_subaccount") ?? MAIN_ACCOUNT
        // Kalshi can move money between subaccounts with this too. Nothing here ever should.
        if (end("destination_subaccount") !== subaccount)
          throw new Refusal(400, "invalid_parameters", "subaccount")
        const transfer = floor.transfer({
          clientId: optional(readText, body, "client_transfer_id"),
          subaccount,
          from: shard("source_exchange_shard"),
          to: shard("destination_exchange_shard"),
          // Kalshi takes this amount in hundredths of a cent.
          amount: readNumber(body, "amount") * 100,
        })
        return ok({ transfer_id: transfer.id })
      }
      case "GET /portfolio/intra_exchange_instance_transfers": {
        const rows = [...floor.transfers].reverse().map(transferRow)
        return ok(page("transfers", rows, query))
      }
      case "GET /portfolio/deposits":
        return ok(page("deposits", paymentRows(floor, "deposit"), query))
      case "GET /portfolio/withdrawals":
        return ok(page("withdrawals", paymentRows(floor, "withdrawal"), query))
      case "GET /portfolio/positions": {
        const ticker = query.get("ticker")
        const onlyHeld = query.get("count_filter") === "position"
        const rows = account()
          .positions.filter(
            (position) =>
              (ticker === null || position.ticker === ticker) &&
              (asked === null || this.shard(position.ticker) === asked) &&
              (!onlyHeld || position.qty !== 0)
          )
          .map((position) => ({
            ticker: position.ticker,
            exchange_index: this.shard(position.ticker),
            position_fp: formatQtyWire(position.qty),
            market_exposure_dollars: money(position.cost),
            realized_pnl_dollars: money(position.realized),
            fees_paid_dollars: money(position.fees),
          }))
        return ok(page("market_positions", rows, query))
      }
      case "GET /portfolio/orders":
        return ok(page("orders", this.listOrders(query, named), query))
      case "GET /historical/fills":
      case "GET /portfolio/fills": {
        const after = Number(query.get("min_ts") ?? 0) * 1_000
        const tickers = query.get("ticker")?.split(",") ?? null
        const isArchive = call === "GET /historical/fills"
        const orderId = query.get("order_id")
        const rows = account(named)
          .fills.filter(
            ({ ts, order }) =>
              ts >= after &&
              ts < this.archivedBefore === isArchive &&
              (asked === null || order.shard === asked) &&
              (tickers === null || tickers.includes(order.ticker)) &&
              (orderId === null || order.orderId === orderId)
          )
          .reverse()
          .map(fillRow)
        return ok(page("fills", rows, query))
      }
      case "GET /portfolio/settlements": {
        const from = Number(query.get("min_ts") ?? 0) * 1_000
        const to = Number(query.get("max_ts") ?? Infinity) * 1_000 + 999
        const rows = floor.settlements
          .filter(
            ({ ts, subaccount }) =>
              ts >= from && ts <= to && (named === null || subaccount === named)
          )
          .reverse()
          .map(settlementRow)
        return ok(page("settlements", rows, query))
      }
      case "POST /portfolio/events/orders":
        return ok(this.create(body, own), 201)
      case "DELETE /portfolio/events/orders":
        for (const { orderId, subaccount } of floor.resting())
          if (named === null || subaccount === named) floor.cancel(orderId)
        return { status: 204 }
      case "GET /portfolio/order_groups":
        return ok({
          order_groups: [...floor.groups.values()]
            .filter(({ subaccount }) => named === null || subaccount === named)
            .map(groupRow),
        })
      case "POST /portfolio/order_groups/create": {
        const shard = readNumber(body, "exchange_index")
        if (!floor.exchanges().includes(shard))
          throw new Refusal(404, "not_found")
        const limit = readQty(body, "contracts_limit_fp")
        const group = floor.createGroup(limit, shard, own)
        return ok({ order_group_id: group.id, exchange_index: shard }, 201)
      }
    }

    const amended = /^POST \/portfolio\/events\/orders\/([^/]+)\/amend$/.exec(
      call
    )?.[1]
    if (amended !== undefined) {
      checkShard(readNumber(body, "exchange_index"), floor.shardOf(amended))
      const expiresTs = readSeconds(body, "expiration_time")
      const [price, qty] = [readPrice(body, "price"), readQty(body, "count")]
      floor.renew(amended, { price, qty, expiresTs }, own)
      return ok({ order_id: amended, ts_ms: this.now() })
    }

    const where = parts.slice(0, -1).join("/")
    if (where === "GET /series") return ok({ series: this.seriesRow(id) })
    if (where === "GET /events") return ok({ event: this.eventRow(id) })
    if (where === "GET /markets")
      return ok({ market: this.marketRow(this.market(id)) })
    if (where === "GET /portfolio/orders") {
      const order = account(named).orders.find(({ orderId }) => orderId === id)
      if (!order) throw new Refusal(404, "not_found")
      return ok({ order: orderRow(order) })
    }
    if (where === "DELETE /portfolio/events/orders") {
      checkShard(asked ?? MAIN_EXCHANGE, floor.shardOf(id))
      const left = floor.cancel(id, own)
      return ok({ order_id: id, reduced_by: formatQtyWire(left) })
    }

    const group = /^(\w+) \/portfolio\/order_groups\/([^/]+)(?:\/(\w+))?$/.exec(
      call
    )
    const groupId = group?.[2]
    if (groupId === undefined) throw new Refusal(404, "not_found")
    const { shard, subaccount } = floor.group(groupId)
    // Left out, this means exchange 0, where our groups are not.
    if ((asked ?? MAIN_EXCHANGE) !== shard || subaccount !== own)
      throw new Refusal(404, "order_group_not_found")
    switch (`${group?.[1] ?? ""} ${group?.[3] ?? ""}`) {
      case "GET ":
        return ok({
          ...groupRow(floor.group(groupId)),
          orders: floor.inGroup(groupId).map(({ orderId }) => orderId),
        })
      case "PUT trigger":
        floor.trip(groupId)
        return ok()
      case "PUT reset":
        floor.resetGroup(groupId)
        return ok()
      case "DELETE ":
        floor.deleteGroup(groupId)
        return ok()
      default:
        throw new Refusal(404, "not_found")
    }
  }

  private create(body: Row, subaccount: number): unknown {
    const ticker = readText(body, "ticker")
    const side = readText(body, "side")
    const tif = readText(body, "time_in_force")
    const selfTrade = readText(body, "self_trade_prevention_type")
    const expires = optional(readSeconds, body, "expiration_time")
    // Milliseconds are the classic mistake here.
    if (expires !== null && (expires % 1_000 !== 0 || expires > 1e13))
      throw new Refusal(400, "invalid_parameters", "expiration_time")
    if (side !== "bid" && side !== "ask")
      throw new Refusal(400, "invalid_parameters", "side")
    if (tif !== "good_till_canceled" && tif !== "immediate_or_cancel")
      throw new Refusal(400, "invalid_parameters", "time_in_force")
    if (selfTrade !== "taker_at_cross" && selfTrade !== "maker")
      throw new Refusal(400, "invalid_parameters", "self_trade_prevention_type")
    checkShard(
      readNumber(body, "exchange_index"),
      this.floor.markets.get(ticker)?.shard ?? null
    )
    const order = this.floor.place({
      clientId: readText(body, "client_order_id"),
      ticker,
      book: side,
      price: readPrice(body, "price"),
      qty: readQty(body, "count"),
      tif: tif === "good_till_canceled" ? "gtc" : "ioc",
      postOnly: body.post_only === true,
      reduceOnly: body.reduce_only === true,
      expiresTs: expires,
      groupId: optional(readText, body, "order_group_id"),
      subaccount,
      selfTrade: selfTrade === "maker" ? "maker" : "taker",
    })
    const { filled, spent, fees } = order
    return {
      order_id: order.orderId,
      client_order_id: order.clientId,
      fill_count: formatQtyWire(filled),
      remaining_count: formatQtyWire(waiting(order)),
      ...(filled > 0 && {
        average_fill_price: (spent.taker / filled / PRICE_ONE).toFixed(6),
        average_fee_paid: ((fees.taker / filled) * 1e-4).toFixed(6),
      }),
      ts_ms: this.now(),
    }
  }

  private shard(ticker: string): number {
    return this.floor.markets.get(ticker)?.shard ?? 0
  }

  private market(ticker: string): MarketSpec {
    const spec = this.floor.markets.get(ticker)
    if (!spec) throw new Refusal(404, "not_found")
    return spec
  }

  private listMarkets(query: URLSearchParams): Row[] {
    const series = query.get("series_ticker")
    const event = query.get("event_ticker")
    const status = query.get("status")
    const tickers = query.get("tickers")?.split(",")
    return [...this.floor.markets.values()]
      .filter(
        (spec) =>
          (series === null || spec.seriesTicker === series) &&
          (event === null || spec.eventTicker === event) &&
          (tickers === undefined || tickers.includes(spec.ticker))
      )
      .map((spec) => this.marketRow(spec))
      .filter((row) => status === null || STATUS_FILTER[status] === row.status)
      .reverse()
  }

  private listTrades(query: URLSearchParams): Row[] {
    const from = Number(query.get("min_ts") ?? 0) * 1_000
    const to = Number(query.get("max_ts") ?? Infinity) * 1_000 + 999
    return this.floor.prints
      .filter(
        ({ ticker, ts }) =>
          ticker === query.get("ticker") && ts >= from && ts <= to
      )
      .map((print) => {
        const { market_ticker, ts_ms: _, ...row } = tradeRow(print)
        const created_time = new Date(print.ts).toISOString()
        return { ...row, ticker: market_ticker, created_time }
      })
      .reverse()
  }

  private listOrders(query: URLSearchParams, of: number | null): Row[] {
    const from = Number(query.get("min_ts") ?? 0) * 1_000
    const status = query.get("status")
    const ticker = query.get("ticker")
    const asked = askedExchange(query)
    return this.floor
      .account(this.lagMs + this.hiddenLagMs, of)
      .orders.filter(
        (order) =>
          order.createdTs >= from &&
          (asked === null || order.shard === asked) &&
          (ticker === null || order.ticker === ticker) &&
          (status === null || order.status === status)
      )
      .map(orderRow)
      .reverse()
  }

  private statusRow(): Row {
    const { paused } = this.floor
    const active = {
      exchange_active: paused !== "exchange",
      trading_active: paused === null,
    }
    return {
      exchange_active: true,
      trading_active: true,
      exchange_index_statuses: this.floor.exchanges().map((shard) => ({
        exchange_index: shard,
        exchange_active: true,
        trading_active: true,
        ...(shard !== MAIN_EXCHANGE && active),
      })),
    }
  }

  private seriesRow(ticker: string): Row {
    const spec = [...this.floor.markets.values()].find(
      ({ seriesTicker }) => seriesTicker === ticker
    )
    if (!spec) throw new Refusal(404, "not_found")
    return {
      ticker,
      title: ticker,
      fee_type: spec.fees.kind,
      fee_multiplier: spec.fees.multiplier,
      exchange_index: spec.shard,
    }
  }

  private eventRow(ticker: string): Row {
    const specs = [...this.floor.markets.values()].filter(
      ({ eventTicker }) => eventTicker === ticker
    )
    const [first] = specs
    if (!first) throw new Refusal(404, "not_found")
    return {
      event_ticker: ticker,
      series_ticker: first.seriesTicker,
      title: first.title,
      markets: specs.map((spec) => this.marketRow(spec)),
    }
  }

  private marketRow(spec: MarketSpec): Row {
    const now = this.now()
    const ending = endingOf(spec)
    const settledTs = this.floor.settledAt.get(spec.ticker)
    const strike = spec.floorStrike
    const status =
      spec.status === "settled"
        ? "finalized"
        : now < spec.openTs
          ? "initialized"
          : now >= spec.closeTs
            ? "closed"
            : "active"
    return {
      ...this.pricesRow(spec.ticker),
      ticker: spec.ticker,
      event_ticker: spec.eventTicker,
      exchange_index: spec.shard,
      title: spec.title,
      yes_sub_title: spec.label,
      open_time: new Date(spec.openTs).toISOString(),
      close_time: new Date(spec.closeTs).toISOString(),
      status,
      ...(strike !== null && {
        strike_type: spec.floorInclusive ? "greater_or_equal" : "greater",
        floor_strike: strike,
      }),
      ...(spec.capStrike !== null && {
        strike_type: "between",
        cap_strike: spec.capStrike,
      }),
      price_ranges: spec.bands.map(({ from, to, step }) => ({
        start: formatPriceWire(from),
        end: formatPriceWire(to),
        step: formatPriceWire(step),
      })),
      result: ending === null ? "" : resultWire(ending),
      ...(ending !== null && {
        settlement_value_dollars: formatPriceWire(payoutOf(ending)),
      }),
      ...(settledTs !== undefined && {
        settlement_ts: new Date(settledTs).toISOString(),
      }),
    }
  }

  private pricesRow(ticker: string): Row {
    const [bid, ask] = (["bid", "ask"] as const).map(
      (side) => this.floor.levels(ticker, side)[0]
    )
    const prints = this.floor.prints.filter((print) => print.ticker === ticker)
    return {
      yes_bid_dollars: formatPriceWire(bid?.[0] ?? 0),
      yes_bid_size_fp: formatQtyWire(bid?.[1] ?? 0),
      yes_ask_dollars: formatPriceWire(ask?.[0] ?? PRICE_ONE),
      yes_ask_size_fp: formatQtyWire(ask?.[1] ?? 0),
      last_price_dollars: formatPriceWire(prints.at(-1)?.price ?? 0),
    }
  }

  /** Bids for YES and bids for NO, worst first. An unknown market is simply empty. */
  private bookRow(ticker: string): Row {
    const known = this.floor.markets.has(ticker)
    const side = (name: BookSide): string[][] =>
      (known ? this.floor.levels(ticker, name) : [])
        .map(([price, qty]) => [
          formatPriceWire(name === "bid" ? price : PRICE_ONE - price),
          formatQtyWire(qty),
        ])
        .reverse()
    return { yes_dollars: side("bid"), no_dollars: side("ask") }
  }

  // Socket

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    const { pathname } = new URL(request.url ?? "/", "http://mock")
    const wrong =
      pathname === SOCKET_SIGN_PATH
        ? this.checkSignature(request, pathname)
        : "not_found"
    const status = this.refuse ?? (wrong === null ? null : 401)
    if (status !== null) {
      // The caller may hang up before it has read this.
      socket.on("error", () => undefined)
      const date = this.tellsTime
        ? `Date: ${new Date(this.now()).toUTCString()}\r\n`
        : ""
      socket.end(
        `HTTP/1.1 ${status} Refused\r\n${date}Connection: close\r\n\r\n`
      )
      return
    }
    this.sockets.handleUpgrade(request, socket, head, (ws) => {
      const client: Client = {
        socket: ws,
        channels: new Map(),
        lastSid: 0,
        sentTs: this.now(),
      }
      this.connections += 1
      this.clients.add(client)
      ws.on("close", () => this.clients.delete(client))
      ws.on("ping", (data: Buffer) => {
        if (!this.silent) ws.pong(data)
      })
      ws.on("message", (data: Buffer) => {
        const command = parseJson(data.toString("utf8"), "command")
        this.commands.push(command)
        const { answerDelayMs = 0 } = this.options
        if (answerDelayMs === 0) this.obey(client, command)
        else
          setTimeout(() => {
            this.obey(client, command)
          }, answerDelayMs)
      })
    })
  }

  private obey(client: Client, command: Row): void {
    const code = this.carryOut(client, command)
    if (code === null) return
    const msg = { code, msg: `Error ${code}` }
    this.send(client, { id: command.id, type: "error", msg })
  }

  /** Returns the error code when it cannot. */
  private carryOut(client: Client, command: Row): number | null {
    const { id } = command
    const params = (command.params ?? {}) as Row
    const kind = readText(command, "cmd")
    const action = optional(readText, params, "action") ?? kind
    const refused = this.refusals.findIndex((entry) => entry.action === action)
    if (refused >= 0) return this.refusals.splice(refused, 1)[0]?.code ?? null

    const tickers = (optional(readList, params, "market_tickers") ??
      []) as string[]
    if (action === "subscribe") {
      const [name] = readList(params, "channels") as string[]
      if (name === undefined || !CHANNELS.includes(name)) return 8
      if (this.options.notAllowed?.includes(name)) return 9
      const byMarket = name === "orderbook_delta"
      if (byMarket && tickers.length === 0) return 2
      if (!this.known(tickers)) return 11
      const running = client.channels.get(name)
      if (running) {
        for (const ticker of tickers) running.markets.add(ticker)
        this.confirm(client, running, id, "ok")
        return null
      }
      const channel: Channel = {
        sid: ++client.lastSid,
        seq: 0,
        markets: new Set(tickers),
        yesPrices: params.use_yes_price === true,
        indexes: new Set(
          (optional(readList, params, "index_ids") ?? []) as string[]
        ),
      }
      client.channels.set(name, channel)
      const msg = { channel: name, sid: channel.sid }
      this.send(client, { id, type: "subscribed", msg })
      if (byMarket) this.sendBooks(client, tickers)
      if (params.send_initial_snapshot === true)
        for (const ticker of tickers) this.sendTicker(ticker, client)
      return null
    }

    const [sid] = readList(params, "sids")
    const found = [...client.channels].find(([, { sid: own }]) => own === sid)
    if (!found) return 7
    const [name, channel] = found
    switch (action) {
      case "unsubscribe":
        this.close(client, name, id)
        return null
      case "get_snapshot":
        if (name !== "orderbook_delta") return 13
        if (tickers.length === 0) return 14
        this.sendBooks(client, tickers, id)
        return null
      case "add_markets":
        if (!this.known(tickers)) return 11
        for (const ticker of tickers) channel.markets.add(ticker)
        this.confirm(client, channel, id, "ok")
        if (name === "orderbook_delta" && this.options.booksOnAdd !== false)
          this.sendBooks(client, tickers)
        if (params.send_initial_snapshot === true)
          for (const ticker of tickers) this.sendTicker(ticker, client)
        return null
      case "delete_markets":
        if (!tickers.every((ticker) => channel.markets.has(ticker))) return 11
        for (const ticker of tickers) channel.markets.delete(ticker)
        this.confirm(client, channel, id, "ok")
        return null
      default:
        return 5
    }
  }

  private known(tickers: string[]): boolean {
    return tickers.every((ticker) => this.floor.markets.has(ticker))
  }

  private confirm(
    client: Client,
    channel: Channel,
    id: unknown,
    type: string
  ): void {
    channel.seq += 1
    const { sid, seq, markets } = channel
    const msg = { market_tickers: [...markets] }
    this.send(client, { id, sid, seq, type, msg })
  }

  private close(client: Client, name: string, id: unknown): void {
    const channel = client.channels.get(name)
    if (!channel) return
    client.channels.delete(name)
    this.confirm(client, channel, id, "unsubscribed")
  }

  private sendBooks(client: Client, tickers: string[], id?: unknown): void {
    const yesPrices = client.channels.get("orderbook_delta")?.yesPrices
    const side = (ticker: string, name: BookSide): string[][] =>
      this.floor
        .levels(ticker, name)
        .map(([price, qty]) => [
          formatPriceWire(
            name === "bid" || yesPrices ? price : PRICE_ONE - price
          ),
          formatQtyWire(qty),
        ])
        .reverse()
    for (const ticker of tickers) {
      const [yes, no] = [side(ticker, "bid"), side(ticker, "ask")]
      this.deliver(
        client,
        "orderbook_delta",
        "orderbook_snapshot",
        {
          market_ticker: ticker,
          // Kalshi leaves an empty side out.
          ...(yes.length > 0 && { yes_dollars_fp: yes }),
          ...(no.length > 0 && { no_dollars_fp: no }),
        },
        id
      )
    }
  }

  private sendChange(
    ticker: string,
    side: BookSide,
    price: Price,
    delta: number
  ): void {
    for (const client of this.clients) {
      const channel = client.channels.get("orderbook_delta")
      if (!channel?.markets.has(ticker)) continue
      const yes = side === "bid"
      this.deliver(client, "orderbook_delta", "orderbook_delta", {
        market_ticker: ticker,
        price_dollars: formatPriceWire(
          yes || channel.yesPrices ? price : PRICE_ONE - price
        ),
        delta_fp: formatQtyWire(delta),
        side: yes ? "yes" : "no",
        ts_ms: this.now(),
      })
    }
    this.sendTicker(ticker)
  }

  private sendTicker(ticker: string, only?: Client): void {
    const { last_price_dollars, ...prices } = this.pricesRow(ticker)
    const msg = {
      market_ticker: ticker,
      price_dollars: last_price_dollars,
      ...prices,
      ts_ms: this.now(),
    }
    if (only) this.deliver(only, "ticker", "ticker", msg)
    else this.publish("ticker", "ticker", msg, ticker)
  }

  /** Sends a message to everyone who asked for this channel and this market. */
  private publish(name: string, type: string, msg: Row, ticker?: string): void {
    for (const client of this.clients) {
      const markets = client.channels.get(name)?.markets
      if (ticker !== undefined && markets?.size && !markets.has(ticker))
        continue
      this.deliver(client, name, type, msg)
    }
  }

  private deliver(
    client: Client,
    name: string,
    type: string,
    msg: Row,
    id?: unknown
  ): void {
    const channel = client.channels.get(name)
    if (!channel || this.muted.has(name)) return
    const { sid } = channel
    const numbered = !UNNUMBERED.has(name)
    const skipped = this.skips.get(name)
    if (numbered && skipped !== false) channel.seq += 1
    if (this.skips.delete(name)) return
    const seq = numbered ? { seq: channel.seq } : {}
    this.send(client, { id, type, sid, ...seq, msg })
  }

  private send(client: Client, message: Row): void {
    if (this.silent) return
    client.sentTs = this.now()
    const when = this.saysWhen
      ? { sending_ts_ms: this.now() - this.transitMs }
      : {}
    client.socket.send(JSON.stringify({ ...message, ...when }))
  }

  private ping(quietMs: number): void {
    if (this.silent) return
    for (const client of this.clients)
      if (this.now() - client.sentTs >= quietMs) {
        client.sentTs = this.now()
        client.socket.ping("heartbeat")
      }
  }
}

/** What Kalshi calls the result of a market that paid this. */
const resultWire = (ending: Ending): string =>
  typeof ending === "number" ? "scalar" : ending

/** One of Kalshi's exchanges where nobody has anything. It is in the list of balances all the same. */
const EMPTY_EXCHANGE = 1

/** The exchange that a request names. Null for all of them. */
function askedExchange(query: URLSearchParams): number | null {
  const asked = query.get("exchange_index")
  return asked === null ? null : Number(asked)
}

/** Refuses a change of an order when the request names another exchange than the one that it is on. With -1 Kalshi looks for it itself. Null for an order or a market that is not there: that is refused later. */
function checkShard(asked: number, shard: number | null): void {
  if (shard !== null && asked !== shard && asked !== -1)
    throw new Refusal(404, "not_found")
}

const STATUS_FILTER: Record<string, string> = {
  unopened: "initialized",
  open: "active",
  closed: "closed",
  settled: "finalized",
}

const waiting = ({ status, qty, filled }: MockOrder): number =>
  status === "resting" ? qty - filled : 0

const money = (amount: Micros): string => (amount / 1_000_000).toFixed(6)

const refusal = (status: number, code: string, details?: string): Answer => ({
  status,
  body: { error: { code, message: code.replaceAll("_", " "), details } },
})

function reply(response: ServerResponse, { status, body }: Answer): void {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(body === undefined ? undefined : JSON.stringify(body))
}

/** One page of a list. The cursor is simply where the next one starts. */
function page(name: string, rows: Row[], query: URLSearchParams): Row {
  const from = Number(query.get("cursor") ?? 0)
  const to = from + Number(query.get("limit") ?? 100)
  return {
    [name]: rows.slice(from, to),
    cursor: to < rows.length ? String(to) : "",
  }
}

const tradeRow = (print: MemoryExchange["prints"][number]) => ({
  trade_id: print.id,
  market_ticker: print.ticker,
  yes_price_dollars: formatPriceWire(print.price),
  no_price_dollars: formatPriceWire(PRICE_ONE - print.price),
  count_fp: formatQtyWire(print.qty),
  taker_outcome_side: print.taker,
  taker_book_side: print.taker === "yes" ? "bid" : "ask",
  is_block_trade: print.block,
  ts_ms: print.ts,
})

const fillRow = (fill: MockFill): Row => ({
  fill_id: fill.id,
  trade_id: fill.id,
  order_id: fill.order.orderId,
  ticker: fill.order.ticker,
  market_ticker: fill.order.ticker,
  exchange_index: fill.order.shard,
  outcome_side: fill.order.book === "bid" ? "yes" : "no",
  book_side: fill.order.book,
  count_fp: formatQtyWire(fill.qty),
  yes_price_dollars: formatPriceWire(fill.price),
  no_price_dollars: formatPriceWire(PRICE_ONE - fill.price),
  is_taker: !fill.maker,
  fee_cost: money(fill.fee),
  created_time: new Date(fill.ts).toISOString(),
  subaccount_number: fill.order.subaccount,
})

const settlementRow = (one: MockSettlement): Row => {
  const { ticker, shard, result, qty, cost, paid, fees, ts } = one
  return {
    ticker,
    exchange_index: shard,
    market_result: resultWire(result),
    yes_count_fp: formatQtyWire(Math.max(0, qty)),
    yes_total_cost_dollars: money(qty > 0 ? cost : 0),
    no_count_fp: formatQtyWire(Math.max(0, -qty)),
    no_total_cost_dollars: money(qty < 0 ? cost : 0),
    revenue: Math.round(paid / 10_000),
    revenue_dollars: money(paid),
    settled_time: new Date(ts).toISOString(),
    fee_cost: money(fees),
    value_dollars: formatPriceWire(payoutOf(result)),
  }
}

const fillMessage = (fill: MockFill): Row => ({
  trade_id: fill.id,
  order_id: fill.order.orderId,
  client_order_id: fill.order.clientId,
  market_ticker: fill.order.ticker,
  exchange_index: fill.order.shard,
  is_taker: !fill.maker,
  yes_price_dollars: formatPriceWire(fill.price),
  count_fp: formatQtyWire(fill.qty),
  fee_cost: money(fill.fee),
  ts_ms: fill.ts,
  post_position_fp: formatQtyWire(fill.position),
  outcome_side: fill.order.book === "bid" ? "yes" : "no",
  book_side: fill.order.book,
  // Kalshi calls it optional.
  ...(fill.order.subaccount !== MAIN_ACCOUNT && {
    subaccount: fill.order.subaccount,
  }),
})

/** What REST and the socket have in common. */
const orderCore = (order: MockOrder): Row => ({
  order_id: order.orderId,
  client_order_id: order.clientId,
  ticker: order.ticker,
  exchange_index: order.shard,
  outcome_side: order.book === "bid" ? "yes" : "no",
  book_side: order.book,
  status: order.status,
  yes_price_dollars: formatPriceWire(order.price),
  fill_count_fp: formatQtyWire(order.filled),
  remaining_count_fp: formatQtyWire(waiting(order)),
  initial_count_fp: formatQtyWire(order.qty),
  taker_fill_cost_dollars: money(order.spent.taker),
  maker_fill_cost_dollars: money(order.spent.maker),
  taker_fees_dollars: money(order.fees.taker),
  maker_fees_dollars: money(order.fees.maker),
  ...(order.groupId !== null && { order_group_id: order.groupId }),
  subaccount_number: order.subaccount,
})

const orderRow = (order: MockOrder): Row => ({
  ...orderCore(order),
  type: "limit",
  created_time: new Date(order.createdTs).toISOString(),
  last_update_time: new Date(order.updatedTs).toISOString(),
  ...(order.expiresTs !== null && {
    expiration_time: new Date(order.expiresTs).toISOString(),
  }),
})

const orderMessage = (order: MockOrder): Row => ({
  ...orderCore(order),
  created_ts_ms: order.createdTs,
  last_updated_ts_ms: order.updatedTs,
  ...(order.expiresTs !== null && { expiration_ts_ms: order.expiresTs }),
})

const transferRow = (transfer: MockTransfer): Row => ({
  transfer_id: transfer.id,
  ...(transfer.clientId !== null && { client_transfer_id: transfer.clientId }),
  source: "event_contract",
  destination: "event_contract",
  source_exchange_shard: transfer.from,
  destination_exchange_shard: transfer.to,
  amount: money(transfer.amount).slice(0, -2),
  status: transfer.status,
  created_ts: Math.floor(transfer.createdTs / 1_000),
})

/** Deposits or withdrawals, the newest first. Kalshi names no exchange for either. */
const paymentRows = (floor: MemoryExchange, kind: MockPayment["kind"]): Row[] =>
  floor.payments
    .filter((payment) => payment.kind === kind)
    .reverse()
    .map((payment) => ({
      id: payment.id,
      status: "applied",
      type: "ach",
      amount_cents: Math.round(payment.amount / 10_000),
      fee_cents: 0,
      created_ts: Math.floor(payment.createdTs / 1_000),
      finalized_ts: Math.floor(payment.createdTs / 1_000),
    }))

const groupRow = (group: MockGroup): Row => ({
  id: group.id,
  contracts_limit_fp: formatQtyWire(group.limit),
  // Kalshi's name for "has tripped".
  is_auto_cancel_enabled: group.tripped,
  exchange_index: group.shard,
})
