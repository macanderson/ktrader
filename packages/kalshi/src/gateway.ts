/**
 * Orders on Kalshi: on the practice exchange, or with real money. The gateway
 * sends an order once, finds out what became of it, and can stop everything.
 * Whether an order is a good idea is not its business: the limits in
 * `@ktrader/core/risk/limits` come first. Server only.
 *
 * - An order that can open a position expires within seconds, so none outlives
 *   this process for long. One that cannot expire can only close a position.
 * - All orders join one of Kalshi's order groups. Tripping it cancels them and
 *   turns away those still on their way. The gateway stops and deletes only the
 *   groups that this bot made, by the ids in `ownGroups`. Those of other tools on
 *   the same account are none of its business. Orders placed by hand are in none.
 * - When an answer gets lost, nothing that could open a position is sent to that
 *   market until it is known what became of the order. Kalshi's socket and lists
 *   tell. Not finding it counts only after a wait, twice in a row, and when the
 *   market's fills and the position show nothing either.
 * - It trades in one subaccount. What Kalshi says about another one, such as the
 *   main account where the owner trades by hand, changes nothing here.
 */
import type { Agent } from "node:http"

import { accountName, PRICE_ONE, SHORT_OF_CASH } from "@ktrader/core"
import type {
  CashMover,
  CashSplit,
  Fill,
  KalshiAccount,
  Micros,
  Order,
  OrderGateway,
  OrderReach,
  OrderRequest,
  Position,
  Qty,
  QueueAnswer,
} from "@ktrader/core"
import { MAX_ORDER_LIFE_MS } from "@ktrader/core/risk/limits"

import { wait } from "./budget"
import type { TokenBudget } from "./budget"
import { Connection } from "./connection"
import type { Timing } from "./connection"
import { DEMO_HOSTS, isLocal, LIVE_HOSTS } from "./hosts"
import type { KalshiHosts } from "./hosts"
import { isDone, isSettled, OrderLog } from "./order-log"
import type { OrderRecord } from "./order-log"
import type { OrderGroup } from "./order-wire"
import {
  fillReportFrom,
  orderNameFrom,
  orderReportFrom,
  subaccountOf,
  verdictOn,
} from "./order-wire"
import { Portfolio } from "./portfolio"
import { isOk, KalshiError, KalshiRest, NOT_ASKED, worthRetrying } from "./rest"
import { authHeaders } from "./sign"
import type { KalshiCredentials } from "./sign"
import { closeOf } from "./tickers"
import { asRow, optional, readQty, readText, WireError } from "./wire"
import type { Row } from "./wire"

/** On top of the socket's own. */
export interface GatewayTiming extends Timing {
  /** How long to wait for news that is usually there within milliseconds. */
  graceMs: number
  /** Between two look-ups while something is unclear. */
  unclearMs: number
  /** Between two look-ups while nothing is. */
  routineMs: number
  /** How long to try before a stop counts as failed. */
  stopMs: number
  /** After this long without an answer to what became of an order, the owner has to look. */
  hopelessMs: number
}

const TIMING = {
  answerMs: 5_000,
  graceMs: 1_000,
  unclearMs: 1_000,
  routineMs: 15_000,
  stopMs: 10_000,
  hopelessMs: 90_000,
  tickMs: 100,
}

export interface GatewayOptions {
  /** `demo` is Kalshi's practice exchange. `live` spends real money. */
  mode: "demo" | "live"
  /** Real money needs exactly `true` here. */
  allowLive?: boolean
  credentials: KalshiCredentials
  /** The exchange that lists the markets to trade: `MarketSpec.shard`. A gateway keeps it for life. */
  shard: number
  /**
   * The main account, 0, unless given. A key that is locked to a subaccount needs
   * that one's number. When it is given, the gateway asks Kalshi before anything
   * else whether the key may use it.
   */
  subaccount?: number
  /** Kalshi stops everything when more contracts than this fill within 15 seconds. Left out, no size stops it. */
  groupLimit?: number
  /**
   * The ids of the order groups that this bot made. The gateway adds and removes
   * them as it makes and deletes groups. Save them before an order goes out, and
   * pass them to the next gateway: a group that is not in here is never touched.
   * One that somebody else deletes stays in here, because a list can trail and a
   * new group that is missing in it must not be forgotten.
   */
  ownGroups?: Set<string>
  /** Share it with other readers behind the same key. */
  budget?: TokenBudget
  /** For networks that need a proxy. */
  agent?: Agent
  now?: () => number
  timing?: Partial<GatewayTiming>
  /** A stand-in for Kalshi on this computer, for tests. */
  hosts?: KalshiHosts
}

const HOSTS = new Map([
  ["demo", DEMO_HOSTS],
  ["live", LIVE_HOSTS],
])
const CHANNELS = ["fill", "user_orders", "order_group_updates"]

/** Kalshi wants a number for every group. The group is there for the stop: how much is bought is up to the owner's limits. */
const NO_GROUP_LIMIT = 1_000_000

/**
 * How a place in the line is asked for. Half of the 300 tokens of the reads stays for what
 * trading needs: the look-ups of orders, fills and positions. Orders and cancels have a budget
 * of their own. An answer later than this says nothing of an order that waits for 5 seconds.
 */
const QUEUE_READ = { spare: 150, timeoutMs: 2_000 }

const MINUTE = 60_000
/** Kalshi's lists trail by a fraction of a second. If it is more than this, they or our clock cannot be trusted. */
const MAX_LAG_MS = 5_000
/** An order that has not turned up this long after its last possible moment does not exist. */
const WAIT_MS = 10_000
/** The same when the socket was away in the meantime, because then only the lists can tell. */
const LONG_WAIT_MS = 30_000

const NOT_RUNNING = "The gateway is not running."
const BROKEN_OFF = "The gateway was stopped while it started."
const STOPPED = "Trading was stopped."
const GROUP_STOPPED =
  "Kalshi stopped the order group: someone tripped it, or too much filled at once."
/** Kalshi's code for a locked key when a request names another subaccount. */
const LOCKED_TO_ANOTHER = "subaccount_is_restricted_by_API_key"
/** Kalshi's codes for an order whose group was tripped or deleted. */
const GROUP_IS_CLOSED = new Set<string | null>([
  "exceeded_order_group_contracts_limit",
  "order_group_not_found",
])

/**
 * Kalshi's codes for an order that the cash does not pay for. The second one is
 * for an account that never had money on the exchange of that market.
 */
const LACKS_MONEY = new Set<string | null>([
  "insufficient_balance",
  "insufficient_shard_balance",
])

export class KalshiGateway implements OrderGateway {
  readonly mode: "demo" | "live"
  /** Why no order that could open a position is accepted, as one sentence. Null while they are. */
  halted: string | null = NOT_RUNNING

  private readonly now: () => number
  private readonly timing: typeof TIMING
  private readonly groupLimit: number
  private readonly ownGroups: Set<string>
  /** As it was given. Null means the main account, and nobody asked for a check. */
  private readonly given: number | null
  private readonly subaccount: number
  readonly cashMover?: CashMover
  /** The check of the key against `given`. Null until it is asked for, and after it failed. */
  private fit: Promise<void> | null = null
  private readonly portfolio: Portfolio
  private readonly connection: Connection
  private readonly log: OrderLog
  private readonly fillListeners = new Set<(fill: Fill) => void>()
  private readonly orderListeners = new Set<(order: Order) => void>()
  private readonly haltListeners = new Set<(why: string) => void>()
  /** Those who wait for something to change. */
  private readonly watchers = new Set<() => void>()
  /** Orders that were asked for and not answered yet. */
  private readonly placing = new Map<string, Promise<Order>>()
  /** Orders in our markets that were not placed here. */
  private readonly foreign = new Set<string>()

  private state: "off" | "starting" | "on" = "off"
  private startedTs = 0
  private groupId: string | null = null
  /** Tripped groups that we know of. Any other one is news of a stop. */
  private readonly tripped = new Set<string>()
  /** Our own ones that we tripped: the groups we traded in and the ones we made to tell of a stop. */
  private readonly trippedHere = new Set<string>()
  /** Goes up with every `stop`, so that a start that was broken off notices and leaves the next one alone. */
  private run = 0
  /** `halt` was called and `resume` has not lifted it. Outlasts `stop` and a start that fails, because Kalshi may not have heard of it. */
  private isStopped = false
  /** How often trading was stopped, so that `resume` notices a stop that came in between. */
  private stops = 0
  /** How often `halt` or `stop` was called here. */
  private calls = 0
  /** Every `halt` that is still under way. */
  private readonly halting = new Set<Promise<void>>()
  private resuming: Promise<void> | null = null
  /** Since when the socket has told us everything, by our clock and by Kalshi's. Null while it does not. */
  private live: { ts: number; theirTs: number } | null = null
  /** Nothing that happened before `live` can be missing any more. */
  private isCaughtUp = false
  /** The latest moment up to which Kalshi's lists were complete when we read them. */
  private asOf = -Infinity
  private lookedTs = -Infinity
  /** What our clock showed last. */
  private tickedTs = -Infinity
  private isLooking = false
  /** How many look-ups in a row failed, and what was wrong with the last one. */
  private failures = 0
  private failure: string | null = null
  private ticking: NodeJS.Timeout | undefined

  constructor(options: GatewayOptions) {
    const { mode, credentials, agent, budget } = options
    const { shard, subaccount = 0 } = options
    const kalshi = HOSTS.get(mode)
    if (mode === "live" && options.allowLive !== true)
      throw new Error("Trading with real money is not allowed here.")
    if (!kalshi) throw new Error(`There is no exchange called "${mode}".`)
    const { hosts = kalshi } = options
    if (hosts !== kalshi && !Object.values({ ...hosts }).every(isLocal))
      throw new Error("Orders go to Kalshi or to this computer, nowhere else.")
    this.mode = mode
    this.now = options.now ?? Date.now
    this.timing = { ...TIMING, ...options.timing }
    this.groupLimit = options.groupLimit ?? NO_GROUP_LIMIT
    this.ownGroups = options.ownGroups ?? new Set()
    this.given = options.subaccount ?? null
    this.subaccount = subaccount

    const rest = new KalshiRest({
      hosts,
      allowLive: mode === "live",
      sign: (method, path, now) => authHeaders(credentials, method, path, now),
      budget,
      now: this.now,
      timeoutMs: this.timing.answerMs,
      tries: 2,
    })
    const portfolio = new Portfolio(rest, shard, subaccount)
    this.portfolio = portfolio
    if (mode === "live" && subaccount === 0)
      this.cashMover = {
        transfers: () => this.reading(() => portfolio.transfers()),
        bring: (move) => portfolio.bring(move),
      }
    this.log = new OrderLog(this.now, {
      fill: (fill) => {
        // Until the start is over they belong to an earlier run.
        if (this.state === "on") tell(this.fillListeners, fill)
      },
      order: (order) => {
        tell(this.orderListeners, order)
        this.changed()
      },
      alarm: (what) => {
        this.alarm(what)
      },
    })
    this.connection = new Connection({
      url: hosts.socket,
      credentials,
      agent,
      now: this.now,
      timing: options.timing,
      channels: CHANNELS.map((name) => ({
        name,
        onMessage: ({ type, msg }) => {
          this.hear(type, asRow(msg, type))
        },
        onBreak: () => {
          this.live = null
          this.isCaughtUp = false
        },
      })),
    })
  }

  /** Why an order that opens a position would be refused right now, as one sentence. Null when all is well. */
  get problem(): string | null {
    if (this.halted !== null || this.isCaughtUp) return this.halted
    const why = this.connection.problem ?? this.failure ?? ""
    return `There is no news about our own orders. ${why}`.trim()
  }

  onFill(listener: (fill: Fill) => void): () => void {
    return subscribe(this.fillListeners, listener)
  }

  /** Every change of an order placed here, also after `place` has answered. */
  onOrder(listener: (order: Order) => void): () => void {
    return subscribe(this.orderListeners, listener)
  }

  /** Trading stopped without a call of `halt`. The reason is one sentence. */
  onHalt(listener: (why: string) => void): () => void {
    return subscribe(this.haltListeners, listener)
  }

  /**
   * Cancels what an earlier run left waiting and connects. Pass it the orders
   * whose end that run did not see, and it finds out what became of them. Read the
   * positions afterwards: they contain the fills of those orders, which `onFill`
   * does not report.
   *
   * After a stop it starts as well, but stays halted until `resume`.
   */
  async start(unsettled: readonly Order[] = []): Promise<Order[]> {
    if (this.state !== "off") throw new Error("The gateway is running already.")
    this.state = "starting"
    this.startedTs = this.now()
    const { run } = this
    /** Waits for a step, and goes no further when `stop` came in the meantime. */
    const step = async <T>(answer: Promise<T>): Promise<T> => {
      const result = await answer
      if (run !== this.run) throw new Error(BROKEN_OFF)
      return result
    }
    try {
      if (this.given !== null) await step(this.checkKey())
      if (this.ownGroups.size === 0 && unsettled.length > 0)
        await step(this.recognize(unsettled))
      const made = await step(this.makeGroup())
      this.groupId = made
      // Read after that, so that a stop pressed elsewhere right now either shows up here or trips the new group.
      const groups = await step(this.groups())
      const wasStopped = groups.some(({ isTripped }) => isTripped)
      // A stopped group stays, because it is what tells the next start about the stop.
      if (wasStopped) this.groupId = null
      // Our own `halt` can have looked before there was a group. From here on it knows the new one and trips it itself.
      else if (this.isStopped) await step(this.trip(made))
      for (const { id, isTripped } of groups)
        if (!isTripped && id !== this.groupId) await step(this.removeGroup(id))
      const records = unsettled.map((order) => this.log.adopt(order))
      await step(this.connect(() => records.every(isDone)))
      this.state = "on"
      // Otherwise it says already what happened on the way.
      if (this.halted === NOT_RUNNING)
        this.halted = wasStopped || this.isStopped ? STOPPED : null
      return records.map(({ order }) => order)
    } catch (error) {
      // After a `stop` the gateway is off, or it belongs to the next start.
      if (run === this.run) this.stop()
      return this.explain(error)
    }
  }

  /** Asks Kalshi which subaccounts the key may use, and throws one sentence that says what to change when ours is not among them. */
  private checkKey(): Promise<void> {
    this.fit ??= this.misfit().then(
      (why) => {
        if (why === null) return
        this.fit = null
        throw new Error(why)
      },
      (error: unknown) => {
        this.fit = null
        throw error
      }
    )
    return this.fit
  }

  private async misfit(): Promise<string | null> {
    const accounts = await this.portfolio.accounts()
    if (accounts.some(({ subaccount }) => subaccount === this.subaccount))
      return null
    const names = accounts.map(({ subaccount }) => accountName(subaccount))
    const ours = accountName(this.subaccount)
    return `The trading key can use ${names.join(" and ") || "no account"}, and not ${ours}. Pick an account that it can use on the Bot page, or use a key for ${ours}.`
  }

  /** Throws the error, in words that say what to change when it is about the subaccount. */
  private async explain(error: unknown): Promise<never> {
    const isLocked =
      error instanceof KalshiError && error.code === LOCKED_TO_ANOTHER
    // When this question fails too, Kalshi's own words are better than none.
    const why = isLocked ? await this.misfit().catch(() => null) : null
    throw why === null ? error : new Error(why)
  }

  /** Reads something of the account, once it is known that the key may use the subaccount. */
  private async reading<T>(read: () => Promise<T>): Promise<T> {
    try {
      if (this.given !== null) await this.checkKey()
      return await read()
    } catch (error) {
      return this.explain(error)
    }
  }

  /** Opens the socket and waits until nothing is missing. */
  private async connect(isReady: () => boolean): Promise<void> {
    const { connection, run } = this
    connection.start()
    // One of a start that was broken off could still be there.
    clearInterval(this.ticking)
    this.ticking = setInterval(() => {
      this.tick()
    }, this.timing.tickMs)
    /** Kalshi's words when the key may not see our own orders. */
    const refusal = (): string | null =>
      CHANNELS.map((name) => connection.refusal(name)).find(
        (words) => words !== null
      ) ?? (connection.isRefused ? connection.problem : null)
    const isUp = (): boolean => this.isCaughtUp && isReady()
    const isOff = (): boolean => run !== this.run
    await this.until(
      () => isUp() || refusal() !== null || isOff(),
      this.timing.hopelessMs
    )
    if (isOff()) throw new Error(BROKEN_OFF)
    if (!isUp())
      throw new Error(
        refusal() ??
          connection.problem ??
          this.failure ??
          "It could not be found out what became of an earlier order."
      )
  }

  /** Disconnects. Waiting orders stay until they expire, so call `halt` first. */
  stop(): void {
    this.run += 1
    this.stops += 1
    this.calls += 1
    clearInterval(this.ticking)
    this.connection.stop()
    this.state = "off"
    this.halted = NOT_RUNNING
    this.changed()
  }

  /** An id is sent once. Asking again returns the order as it is, up to an hour after its end. */
  place(request: OrderRequest): Promise<Order> {
    const { clientId } = request
    const asked = this.placing.get(clientId)
    if (asked) return asked
    const known = this.log.get(clientId)
    if (known) return Promise.resolve(known.order)
    const placing = this.send(request).finally(() => {
      this.placing.delete(clientId)
    })
    this.placing.set(clientId, placing)
    return placing
  }

  reachOf(clientId: string): OrderReach {
    const record = this.log.get(clientId)
    if (!record) return "kept"
    const { phase, isSent } = record
    if (phase === "sent" || phase === "written off") return "sent"
    return phase === "queued" || (phase === "refused" && !isSent)
      ? "kept"
      : "answered"
  }

  exchangeTsOf(clientId: string): number | null {
    return this.log.get(clientId)?.exchangeTs ?? null
  }

  async queuePositionOf(orderId: string): Promise<QueueAnswer> {
    const { status, body, code, message, signedTs } = await this.portfolio
      .queuePosition(orderId, QUEUE_READ)
      // Nothing that goes wrong with a note may reach the trading.
      .catch((error: unknown) => ({
        ...NOT_ASKED,
        ...{ code: null, message: String(error) },
      }))
    const isLimited = status === 429 || code === NOT_ASKED.code
    const isSent = signedTs !== NOT_ASKED.signedTs
    const reach = status !== null ? "answered" : isSent ? "sent" : "kept"
    const said =
      status === 200 && typeof body === "object" && body !== null
        ? (body as Row).queue_position_fp
        : undefined
    if (typeof said === "string" && /^\d+(\.\d+)?$/.test(said))
      return { position: said, error: null, reach, isLimited }
    const error =
      status === null
        ? message
        : status === 200
          ? "The answer has no queue position."
          : [status, code ?? message].join(" ")
    return { position: null, error, reach, isLimited }
  }

  private async send(request: OrderRequest): Promise<Order> {
    const { ticker, clientId, reduceOnly } = request
    const { graceMs } = this.timing
    const record = this.log.add(request)
    const deadline = this.now() + graceMs
    for (;;) {
      const objection = this.objection(request)
      const problem = objection ?? (reduceOnly ? null : this.obstacle(ticker))
      if (problem === null) break
      const leftMs = deadline - this.now()
      if (objection !== null || leftMs <= 0) {
        this.log.refuse(record, problem)
        return record.order
      }
      const isOver = (): boolean =>
        this.halted !== null || this.obstacle(ticker) === null
      await this.until(isOver, leftMs)
    }

    // From here on the market counts as taken. A stopped group turns everything away, and closing has to stay possible.
    this.log.sent(record)
    const groupId = this.halted === null ? this.groupId : null
    const answer = await this.portfolio
      .create(request, groupId)
      .catch((error: unknown) => {
        // The request could not be made, for example because the key did not sign. Whether anything left is not judged here: it is an order without an answer, and the regular lookup settles it. Left as it was, its market would stay taken for good.
        this.log.lose(record, this.now())
        this.log.doubt(record)
        throw error
      })
    const verdict = verdictOn(answer, clientId)
    switch (verdict.kind) {
      case "accepted":
        record.exchangeTs = verdict.exchangeTs ?? record.exchangeTs
        this.log.learn(record, verdict)
        break
      case "refused":
        this.log.refuse(
          record,
          LACKS_MONEY.has(answer.code)
            ? `${SHORT_OF_CASH} ${answer.message}`
            : answer.message
        )
        if (GROUP_IS_CLOSED.has(answer.code) && groupId === this.groupId)
          this.block(GROUP_STOPPED)
        break
      case "unknown":
        this.log.lose(record, answer.signedTs)
    }
    await this.until(() => isSettled(record), graceMs)
    if (!isSettled(record)) this.log.doubt(record)
    return record.order
  }

  /**
   * Keeps a waiting order alive until `expiresTs`. Returns the order as it is
   * afterwards. One that could not be renewed simply ends on time.
   */
  async renew(
    { clientId }: Pick<Order, "clientId">,
    expiresTs: number
  ): Promise<Order> {
    const record = this.log.get(clientId)
    if (!record) throw new Error(`There is no order with the id ${clientId}.`)
    const { order, phase } = record
    const { orderId, ticker } = order
    if (phase !== "open" || orderId === null) return order
    if (this.obstacle(ticker) ?? expiryProblem(expiresTs, this.now()))
      return order

    const answer = await this.portfolio.renew(orderId, order, expiresTs)
    const isDoubtful = worthRetrying(answer) && answer.status !== 429
    // When the answer got lost the order may live until then, so that is what to reckon with.
    if (isOk(answer) || answer.code === "AMEND_ORDER_NO_OP" || isDoubtful)
      this.log.renewed(record, expiresTs)
    return record.order
  }

  /** Throws when Kalshi does not confirm it, or when it is not known whether the order exists. */
  async cancel({
    clientId,
    orderId,
    ticker,
  }: Pick<Order, "clientId" | "orderId" | "ticker">): Promise<void> {
    const { answerMs, graceMs } = this.timing
    const record = this.log.get(clientId)
    if (record) {
      const isAnswered = (): boolean =>
        record.order.orderId !== null || record.isUnanswered || isDone(record)
      await this.until(isAnswered, answerMs)
      if (isDone(record)) return
    }
    const id = record?.order.orderId ?? orderId
    if (id === null)
      throw new Error("It is not known yet whether this order exists.")
    const answer = await this.portfolio.cancel(id, ticker)
    const refusal = new KalshiError(answer.message, answer.status, answer.code)
    // Mostly this means that the order has ended already. Kalshi warns that it can be there all the same, so that has to be looked up.
    const seemsGone = answer.status === 404 || answer.code === "market_inactive"
    if (!isOk(answer) && !seemsGone) throw refusal
    if (!record) {
      if (!seemsGone) return
      const { isOpen } = orderReportFrom(await this.portfolio.order(id))
      if (isOpen === false) return
      throw refusal
    }
    const left = isOk(answer) ? readCanceled(answer.body, id) : null
    if (left === null) this.log.gone(record)
    else {
      const filledQty = record.order.qty - left
      this.log.learn(record, { orderId: id, filledQty, isOpen: false })
    }
    await this.until(() => isDone(record), graceMs)
    if (seemsGone && !isDone(record)) throw refusal
  }

  /**
   * Works without `start`, because it trips every group in `ownGroups`. It also
   * makes one and trips that, unless it could trip its own. So a gateway that
   * shares the set notices the stop although it is still starting or resuming. A
   * gateway with a copy, as in another process, notices only that a group it uses
   * was tripped.
   * Resolves once Kalshi shows a group that was tripped since the call, none that is
   * still open and no order that is waiting in one. Otherwise it throws. New orders
   * are blocked here either way, and what is waiting expires by itself.
   * This one stays halted until `resume`, also when it is only starting or starts later.
   */
  halt(): Promise<void> {
    const halting = this.haltAll().finally(() => {
      this.halting.delete(halting)
    })
    this.halting.add(halting)
    return halting
  }

  private async haltAll(): Promise<void> {
    this.stops += 1
    this.calls += 1
    this.isStopped = true
    this.halted ??= STOPPED
    const { groupId } = this
    /** Ours, if it was still open. Then its end tells of this stop, however early the list shows it. */
    const open = groupId !== null && !this.tripped.has(groupId) ? groupId : null
    /** The groups that were tripped already. They say nothing about this stop. */
    let before: ReadonlySet<string> | null = null
    // At once, without waiting for the list below. If it fails, the sweep does it again.
    if (groupId !== null) this.trip(groupId).catch(() => undefined)
    /** Whether a group of our own tells of this stop. Someone else's alone is not enough: its own gateway may be tripping it too, and would take our stop for its own. */
    let hasMark = groupId !== null
    let problem = "It still shows waiting orders."
    const deadline = this.now() + this.timing.stopMs
    for (let looks = 1; looks <= 2 || this.now() < deadline; looks++) {
      try {
        const groups = await this.groups()
        const leaveMark = async (): Promise<void> => {
          await this.mark(groups)
          hasMark = true
        }
        before ??= new Set(
          groups
            .filter(({ id, isTripped }) => isTripped && id !== open)
            .map(({ id }) => id)
        )
        const isStopped = await this.sweep(groups, before, hasMark, leaveMark)
        // Without a group of our own this is meant for a gateway elsewhere, and that one may be just about to get one.
        if (isStopped && hasMark && (looks > 1 || groupId !== null)) return
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error)
      }
      await wait(200)
    }
    throw new Error(`Kalshi has not confirmed the stop. ${problem}`)
  }

  /** Stops what is still running. Returns true when there was nothing left and a group outside `before` tells of the stop. */
  private async sweep(
    groups: readonly OrderGroup[],
    before: ReadonlySet<string>,
    hasMark: boolean,
    leaveMark: () => Promise<void>
  ): Promise<boolean> {
    const running = groups.filter(({ isTripped }) => !isTripped)
    const isMarked = groups.some(
      ({ id, isTripped }) => isTripped && !before.has(id)
    )
    const needsMark = !hasMark || (running.length === 0 && !isMarked)
    // Side by side, because either one alone gets rid of the waiting orders.
    const [canceled] = await Promise.all([
      this.cancelWaiting(),
      ...running.map(({ id }) => this.trip(id)),
      ...(needsMark ? [leaveMark()] : []),
    ])
    return running.length === 0 && isMarked && canceled === 0
  }

  /**
   * Leaves a tripped group at Kalshi that tells of this stop, in place of the ones
   * that tell of earlier stops, so that they do not pile up. `groups` was read before
   * the new one was made. So stops at the same time never delete the newest one.
   */
  private async mark(groups: readonly OrderGroup[]): Promise<void> {
    // If the answer gets lost, the next look makes another. Nobody can tell that the lost one is ours, and it holds no order.
    const made = await this.makeGroup(true)
    await this.trip(made, true)
    // They go last, because until then a start has to know about the stop before.
    for (const { id, isTripped } of groups)
      if (isTripped) await this.removeGroup(id)
  }

  /**
   * An older bot did not save which groups it made. Our own ids of its orders
   * prove which ones they are in.
   */
  private async recognize(unsettled: readonly Order[]): Promise<void> {
    const ours = new Set(unsettled.map(({ clientId }) => clientId))
    const made = unsettled.map(({ createdTs }) => createdTs)
    const fromTs = Math.min(...made) - MINUTE
    for (const row of await this.portfolio.orders({ fromTs })) {
      const clientId = optional(readText, row, "client_order_id")
      const groupId = optional(readText, row, "order_group_id")
      if (clientId !== null && groupId !== null && ours.has(clientId))
        this.ownGroups.add(groupId)
    }
  }

  /** Noted at once, also when the start that asked for it was broken off. */
  private async makeGroup(urgent = false): Promise<string> {
    const id = await this.portfolio.createGroup(this.groupLimit, urgent)
    this.ownGroups.add(id)
    return id
  }

  private async removeGroup(id: string): Promise<void> {
    await this.portfolio.deleteGroup(id)
    this.ownGroups.delete(id)
  }

  /** A group that is not ours can tell of someone else's stop, which a `resume` that is waiting must not lift. */
  private async trip(id: string, isOurs = id === this.groupId): Promise<void> {
    await this.portfolio.tripGroup(id)
    this.tripped.add(id)
    if (isOurs) this.trippedHere.add(id)
  }

  /** The groups of this bot in Kalshi's list. Remembers which ones are tripped. */
  private async groups(): Promise<OrderGroup[]> {
    const all = await this.portfolio.groups()
    const groups = all.filter(({ id }) => this.ownGroups.has(id))
    for (const { id, isTripped } of groups) if (isTripped) this.tripped.add(id)
    return groups
  }

  /** Cancels the waiting orders of this bot's groups one by one. Returns how many there were. */
  private async cancelWaiting(): Promise<number> {
    const { portfolio } = this
    const rows = await portfolio.orders({ status: "resting" })
    const waiting = rows.filter((row) => {
      const id = optional(readText, row, "order_group_id")
      return id !== null && this.ownGroups.has(id)
    })
    await Promise.all(
      waiting.map((row) =>
        portfolio.cancel(readText(row, "order_id"), readText(row, "ticker"))
      )
    )
    return waiting.length
  }

  /** Asking again while it is under way changes nothing. A second one would take the new group away from orders that already go out. */
  resume(): Promise<void> {
    this.resuming ??= this.reopen().finally(() => {
      this.resuming = null
    })
    return this.resuming
  }

  /**
   * Opens a new group instead of resetting the old one, so that orders from before
   * the stop are still turned away. It lifts the stops that we know of when it is
   * asked for. After any other it stays halted and throws.
   */
  private async reopen(): Promise<void> {
    if (this.state !== "on") throw new Error(NOT_RUNNING)
    if (this.halted === null) return
    const { calls } = this
    const known = new Set(this.tripped)
    // One of ours that is still under way would trip the new group too.
    await Promise.allSettled(this.halting)
    for (const id of this.trippedHere) known.add(id)
    if (calls !== this.calls) return this.giveWay()
    const { stops } = this
    // News about the old group is no longer a reason to stop.
    this.groupId = null
    const made = await this.makeGroup()
    this.groupId = made
    // Read after that, so that a stop from another process either shows up here or trips the new group.
    const groups = await this.groups()
    const isNews = groups.some(
      ({ id, isTripped }) => isTripped && !known.has(id)
    )
    // They go last, because until then the next start has to know about the stop.
    if (!isNews)
      for (const { id } of groups) if (id !== made) await this.removeGroup(id)
    if (isNews || stops !== this.stops) return this.giveWay()
    this.isStopped = false
    this.halted = null
  }

  private async giveWay(): Promise<never> {
    await this.halt()
    throw new Error("Trading was stopped again in the meantime.")
  }

  /** Includes orders placed by hand. They have no client id. */
  async openOrders(): Promise<Order[]> {
    const rows = await this.portfolio.orders({ status: "resting" })
    return rows.map((row) => {
      const { isOpen: _, ...report } = orderReportFrom(row)
      const ours = this.log.find(report)?.order
      const createdTs = report.createdTs ?? this.now()
      return {
        ...report,
        clientId: report.clientId ?? "",
        tif: "gtc",
        postOnly: ours?.postOnly ?? false,
        reduceOnly: false,
        reason: ours?.reason ?? "Not placed by this run.",
        status: "resting",
        avgPrice: ours?.avgPrice ?? null,
        createdTs,
        updatedTs: ours?.updatedTs ?? createdTs,
        error: null,
      }
    })
  }

  positions(): Promise<Position[]> {
    return this.reading(() => this.portfolio.positions())
  }

  balance(): Promise<Micros> {
    return this.reading(() => this.portfolio.balance())
  }

  cashSplit(): Promise<CashSplit> {
    return this.reading(() => this.portfolio.cashSplit())
  }

  // Without the check of the key: whoever has to pick another account asks this.
  accounts(): Promise<KalshiAccount[]> {
    return this.portfolio.accounts()
  }

  // What stands in the way of an order

  /** Why an order cannot go out, now or later. */
  private objection(request: OrderRequest): string | null {
    if (this.state !== "on") return NOT_RUNNING
    if (!request.reduceOnly && this.halted !== null) return this.halted
    return formProblem(request, this.now())
  }

  /** Why an order that can open a position has to wait. */
  private obstacle(ticker: string): string | null {
    if (this.problem !== null || !this.log.isFrozen(ticker)) return this.problem
    return "It is not known yet what became of an earlier order on this market."
  }

  /** Kalshi stopped our group. Nothing more is sent on our side either. */
  private block(why: string): void {
    // A look-up can still be on its way after the end.
    if (this.state === "off") return
    if (this.groupId !== null) this.tripped.add(this.groupId)
    this.stops += 1
    // During a start `halted` does not show our own `halt` yet, and this is only the echo of it.
    if (this.isStopped) return
    if (this.halted !== null && this.halted !== NOT_RUNNING) return
    this.halted = why
    tell(this.haltListeners, why)
    this.changed()
  }

  /** Something happened that this code cannot put right, so the owner has to look. */
  private alarm(what: string): void {
    if (this.halted === what) return
    this.halted = what
    tell(this.haltListeners, what)
    // The block on our side holds even if this fails, and orders expire within seconds.
    this.halt().catch(() => undefined)
    this.changed()
  }

  // News from Kalshi

  private hear(type: string, row: Row): void {
    switch (type) {
      case "user_order":
        this.takeOrder(row)
        return
      case "fill":
        this.takeFill(row)
        return
      case "order_group_updates": {
        const event = readText(row, "event_type")
        const id = readText(row, "order_group_id")
        if (event === "triggered") this.tripped.add(id)
        const isOurs = id === this.groupId
        if (isOurs && (event === "triggered" || event === "deleted"))
          this.block(GROUP_STOPPED)
      }
    }
  }

  /** A key that is not locked hears of every subaccount, and an id of ours can exist in another one too. */
  private isElsewhere(row: Row): boolean {
    const stated = subaccountOf(row)
    if (stated !== null) return stated !== this.subaccount
    if (this.subaccount === 0) return false
    // Kalshi may leave the number out. Then an order with our id and another number of Kalshi's is not ours.
    const name = orderNameFrom(row)
    const known = this.log.find(name)?.order.orderId ?? null
    return known !== null && known !== name.orderId
  }

  private takeOrder(row: Row): void {
    if (this.isElsewhere(row)) return
    // Only our own are read in full. Others may look like anything.
    const record = this.log.find(orderNameFrom(row))
    if (!record) return
    const report = orderReportFrom(row)
    // The stream can be faster than the answer to the order, whose time counts more.
    record.exchangeTs ??= report.createdTs
    this.log.learn(record, report)
  }

  private takeFill(row: Row): void {
    if (this.isElsewhere(row)) return
    const record = this.log.find(orderNameFrom(row))
    if (!record) return
    const fill = fillReportFrom(row)
    // One that took what was offered did so as it came in. One that waited came in earlier.
    if (!fill.maker) record.exchangeTs ??= fill.ts
    this.log.fill(record, fill)
  }

  // Looking things up

  /**
   * Our clock was set back by `ms`, as a correction of one that ran ahead does. What
   * only waits for a time moves back with it, or nothing would be looked up until the
   * old time came round again. The times of the orders stay: Kalshi goes by them.
   */
  private clockSetBack(ms: number): void {
    this.lookedTs -= ms
    this.startedTs -= ms
    // Until the lists have caught up, both of its times are only a mark to wait for. The next lines set a new one.
    if (this.isCaughtUp && this.live) this.live.ts -= ms
    else this.live = null
  }

  private tick(): void {
    const { connection, log, timing } = this
    const now = this.now()
    if (now < this.tickedTs) this.clockSetBack(this.tickedTs - now)
    this.tickedTs = now
    if (!this.live && CHANNELS.every((name) => connection.has(name)))
      this.live = {
        ts: now,
        // If Kalshi did not say, count on the largest difference between the clocks that we accept.
        theirTs: connection.sentTs ?? now + MAX_LAG_MS,
      }
    const unclear = log.unclear()
    for (const record of unclear) {
      const sinceTs = Math.max(record.lastTs, this.startedTs)
      if (record.isReported || now <= sinceTs + timing.hopelessMs) continue
      record.isReported = true
      this.alarm(
        `It cannot be found out what became of an order on ${record.order.ticker}.`
      )
    }
    log.forget(now - 60 * MINUTE)
    this.changed()

    const isUrgent =
      unclear.length > 0 ||
      (this.live ? !this.isCaughtUp : log.unfinished().length > 0)
    const pauseMs = isUrgent
      ? Math.min(timing.routineMs, timing.unclearMs * 2 ** this.failures)
      : timing.routineMs
    if (this.isLooking || now - this.lookedTs < pauseMs) return
    this.lookedTs = now
    void this.lookUp()
  }

  private async lookUp(): Promise<void> {
    this.isLooking = true
    try {
      this.failure = await this.compare()
      this.failures = 0
    } catch (error) {
      if (!(error instanceof KalshiError || error instanceof WireError))
        throw error
      this.failure = error.message
      this.failures += 1
    } finally {
      this.isLooking = false
    }
    this.changed()
  }

  /**
   * Compares what we know with Kalshi's own lists, because the socket can lose a
   * message without a trace. Returns what is wrong with the lists, if anything.
   */
  private async compare(): Promise<string | null> {
    const { live, groupId, portfolio, log } = this
    // Asked first, so that everything read afterwards is at least this fresh.
    const asOf = await portfolio.asOf()
    // Measured at once: how long the reads below take says nothing about Kalshi's records.
    const lagMs = Math.abs(this.now() - asOf)
    const isFresher = asOf > this.asOf
    this.asOf = Math.max(asOf, this.asOf)

    const made = log.unfinished().map(({ order }) => order.createdTs)
    const fromTs = Math.min(this.now(), ...made) - MINUTE
    for (const row of await portfolio.orders({ fromTs })) this.takeOrder(row)
    for (const { order, saidFilled } of log.unclear())
      if (order.orderId !== null && order.filledQty < saidFilled)
        for (const row of await portfolio.fills({ orderId: order.orderId }))
          this.takeFill(row)
    if (isFresher)
      for (const record of log.unclear())
        if (isLost(record)) await this.search(record, asOf)

    // Also without a group of our own, so that `resume` knows which stops came before it.
    const group = (await this.groups()).find(({ id }) => id === groupId)
    if (group?.isTripped && groupId === this.groupId) this.block(GROUP_STOPPED)

    if (lagMs > MAX_LAG_MS) {
      this.isCaughtUp = false
      return `Kalshi's records are ${Math.round(lagMs / 1_000)} seconds behind, or this computer's clock is wrong.`
    }
    if (live !== null && live === this.live && asOf > live.theirTs)
      this.isCaughtUp = true
    return null
  }

  /** The list that was just read does not show this lost order. Decides whether it can still turn up. */
  private async search(record: OrderRecord, asOf: number): Promise<void> {
    const { createdTs, ticker } = record.order
    const sawAll = this.live !== null && this.live.ts <= createdTs
    // Kalshi's clock against Kalshi's clock, because ours may be off.
    if (asOf <= record.lastTs + (sawAll ? WAIT_MS : LONG_WAIT_MS)) return
    record.missing += 1
    if (record.missing < 2 || !(await this.addsUp(ticker, asOf))) return
    // The socket or a fill may have shown it while we were reading.
    if (isLost(record)) this.log.writeOff(record)
  }

  /** Whether the fills of a market explain the position. If one belongs to an order of ours that the list did not show, takes that in. */
  private async addsUp(ticker: string, asOf: number): Promise<boolean> {
    const { portfolio, log, foreign } = this
    const fills = (await portfolio.fills({ ticker })).map(fillReportFrom)
    for (const { orderId, clientId } of fills) {
      if (foreign.has(orderId) || log.find({ orderId, clientId })) continue
      // Fills do not say which client id they belong to. Only their order does.
      const row = await portfolio.order(orderId)
      if (log.find(orderNameFrom(row))) this.takeOrder(row)
      else foreign.add(orderId)
    }
    const [position] = await portfolio.positions(ticker)
    const held = fills.reduce(
      (sum, { book, qty }) => sum + (book === "bid" ? qty : -qty),
      0
    )
    // After the result is in, Kalshi keeps the fills and drops the position.
    const isOver = asOf > (closeOf(ticker) ?? Infinity)
    return position ? position.qty === held : held === 0 || isOver
  }

  // Waiting

  private changed(): void {
    for (const check of [...this.watchers]) check()
  }

  /** Waits until something is the case, but not longer than `ms`. */
  private until(isMet: () => boolean, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = (): void => {
        clearTimeout(timer)
        this.watchers.delete(check)
        resolve()
      }
      const check = (): void => {
        if (isMet()) finish()
      }
      const timer = setTimeout(finish, ms)
      this.watchers.add(check)
      check()
    })
  }
}

/** Kalshi has not shown an order that it never confirmed. With a number, it is known to exist. */
const isLost = ({ phase, order }: OrderRecord): boolean =>
  phase === "sent" && order.orderId === null

/** What our own rules leave no room for, whatever limits the caller has checked before. */
function formProblem(request: OrderRequest, now: number): string | null {
  const { clientId, price, qty, tif, postOnly, reduceOnly, expiresTs } = request
  if (!/^[\w\-:+=/]{1,64}$/.test(clientId)) return "The order has no usable id."
  if (!Number.isInteger(qty) || qty <= 0) return "The order has no valid size."
  if (!Number.isInteger(price) || price <= 0 || price >= PRICE_ONE)
    return "The order has no valid price."
  if (tif === "ioc") {
    if (postOnly || expiresTs !== null)
      return "An order that fills at once can neither wait nor expire."
    return reduceOnly
      ? null
      : "An order that can open a position needs an expiry."
  }
  if (reduceOnly)
    return "Only an order that fills at once can be limited to closing."
  return expiryProblem(expiresTs, now)
}

function expiryProblem(expiresTs: number | null, now: number): string | null {
  if (expiresTs === null || !Number.isInteger(expiresTs / 1_000))
    return "A waiting order needs an expiry in whole seconds."
  if (expiresTs <= now) return "The order has already expired."
  // Rounding up to whole seconds can add almost one.
  return expiresTs < now + MAX_ORDER_LIFE_MS + 1_000
    ? null
    : `An order may wait ${MAX_ORDER_LIFE_MS / 1_000} seconds before it has to be renewed.`
}

/** How many contracts a cancel took out of the book. Null when the answer does not say so for this order: Kalshi's can be about another one. */
function readCanceled(body: unknown, orderId: string): Qty | null {
  try {
    const row = asRow(body, "cancel")
    const isOurs = readText(row, "order_id") === orderId
    return isOurs ? readQty(row, "reduced_by") : null
  } catch (error) {
    if (!(error instanceof WireError)) throw error
    return null
  }
}

function subscribe<T>(listeners: Set<T>, listener: T): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function tell<T>(listeners: Iterable<(news: T) => void>, news: T): void {
  for (const listener of [...listeners]) listener(news)
}
