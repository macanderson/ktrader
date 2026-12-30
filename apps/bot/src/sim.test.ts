/**
 * The trader on an exchange behind a bad line, with a store that fails now and
 * then, while its process dies and hands over at random moments.
 *
 * Every seed is one bad day. The exchange behind the line is honest, and so is
 * the test's own count of what reached it. Against those the trader has to keep
 * its promises:
 *
 * 1. No order is sent twice, whatever dies in between.
 * 2. An order is in the saved books before it leaves, and an order that opens
 *    a position is in the signal log before it leaves.
 * 3. Only the holder of the lease sends anything.
 * 4. What can still trade at the exchange is in the saved books.
 * 5. The limits hold at the exchange itself, not only in the bot's books.
 * 6. When the day is over the books, the exchange and a plain count of the
 *    money agree to the last unit.
 * 7. The signal log is one unbroken chain: every order that opens a position
 *    has exactly one line, written before its market closed, and every trade
 *    of such an order is in it once.
 * 8. Once a loss has reached its limit the run ends for that reason. What waits
 *    is canceled, nothing that opens a position leaves any more, and a process
 *    that starts later leaves it at that. The loss of the day ends nothing: the
 *    run opens no position while that loss stands at its limit.
 *
 * A limit on losses is hard to reach: an order is refused when its worst case
 * would go past one. So promise 8 has days of its own, on which the owner narrows
 * a limit to what is lost already.
 *
 * A few seeds run with every check. `SIM_SEEDS=2000` runs more.
 */
import type {
  BotControl,
  FeeSchedule,
  Fill,
  LiveEvent,
  MarketSpec,
  OrderRequest,
  RiskLimits,
  StopReason,
} from "@ktrader/core"
import { CONTRACT, DOLLAR, PRICE_ONE } from "@ktrader/core"
import type { Account } from "@ktrader/core/risk/account"
import {
  drawdown,
  marketRisk,
  openAccount,
  openPositions,
  pnlOnDay,
  STANDARD_FEES,
  totalPnl,
  totalRisk,
} from "@ktrader/core/risk/account"
import { MAX_ORDER_LIFE_MS } from "@ktrader/core/risk/limits"
import { openOrders } from "@ktrader/core/risk/order-machine"
import { createPaperExchange } from "@ktrader/core/sim/paper-exchange"
import type { Faults, News } from "@ktrader/core/sim/unreliable-exchange"
import {
  createUnreliableExchange,
  NO_FAULTS,
} from "@ktrader/core/sim/unreliable-exchange"
import { createRandom } from "@ktrader/core/testing/random"
import type { BotHistory, BotSaved, DocumentStore } from "@ktrader/db"
import {
  changeBotControl,
  checkSignals,
  memoryStore,
  readBotControl,
  readSignalLines,
  readSignals,
} from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { closes } from "./legs"
import { fedWith, OWNER, plainEngine } from "./testing/bench"
import { dayOf, limitsOf, ruleOf, TICK_MS } from "./testing/day"
import { flakyGateway } from "./testing/flaky-gateway"
import type { FlakyGateway } from "./testing/flaky-gateway"
import type { Trader, TraderTiming } from "./trader"

const SEEDS = Number(process.env.SIM_SEEDS ?? 40)
if (!Number.isInteger(SEEDS) || SEEDS < 1)
  throw new Error("SIM_SEEDS has to be a whole number of seeds, 1 or more.")

const CASH = 100 * DOLLAR

/** Everything a real bot waits minutes for, in seconds: the day is two minutes long. */
const TIMING: Partial<TraderTiming> = {
  controlMs: 1_000,
  heartbeatMs: 2_000,
  leaseMs: 5_000,
  leaseRetryMs: 500,
  answerMs: 2_000,
  fillWaitMs: 30_000,
  doubtMs: 40_000,
  positionsMs: 6_000,
  recheckMs: 3_000,
  leaveMs: 4_000,
  venueRetryMs: 1_000,
  historyMs: 3_000,
  historyRetryMs: 1_000,
  equityMs: 2_000,
}

/** What goes wrong in a run. */
interface Trouble {
  line: Faults
  /** How often the store does not answer, before or after it did what was asked. */
  store: number
  /** How often the process dies at the end of a look. */
  restart: number
  /** How often it dies between saving an order and sending it. */
  crash: number
  /** How often a shift ends and the next one takes over. */
  handover: number
}

function badDay(random: { uniform(): number }): Trouble {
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
    store: upTo(0.03),
    restart: upTo(0.01),
    crash: upTo(0.03),
    handover: upTo(0.01),
  }
}
const GOOD_DAY: Trouble = {
  line: NO_FAULTS,
  store: 0,
  restart: 0,
  crash: 0,
  handover: 0,
}

function must(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(what)
}

type LossStop = Extract<StopReason, "daily_loss" | "total_loss" | "drawdown">

/** The limits on losses. Two end the run once they are reached. The one of the day only holds it back. */
const LOSS_LIMITS = [
  ["daily_loss", "maxDailyLoss"],
  ["total_loss", "maxTotalLoss"],
  ["drawdown", "maxDrawdown"],
] as const satisfies readonly (readonly [LossStop, keyof RiskLimits])[]

const isLossStop = (reason: StopReason | null): reason is LossStop =>
  LOSS_LIMITS.some(([stop]) => stop === reason)

/** What counts against each of them, by an account's books. */
const lossOf = (account: Account, stop: LossStop, now: number): number =>
  stop === "drawdown"
    ? drawdown(account)
    : stop === "total_loss"
      ? -totalPnl(account)
      : -pnlOnDay(account, now)

/** Every market of these days charges the usual fee. */
const feesOf = (): FeeSchedule => STANDARD_FEES

/** A loss may stand at its limit for this long before the run ends: the lease of a dead process, and a few tries to read and to save. */
const STOP_WITHIN_MS = 15_000
/** What waits is gone this long after the stop: an order that is not renewed lives no longer, whatever gets lost. */
const GONE_WITHIN_MS = MAX_ORDER_LIFE_MS + 5_000

const newTally = () => ({
  sent: 0,
  filled: 0,
  partFilled: 0,
  turnedDown: 0,
  deaths: 0,
  handovers: 0,
  storeFailures: 0,
  /** Times that the loss of the day reached its limit. */
  heldBack: 0,
  signals: 0,
  refusedSignals: 0,
  remainders: 0,
  stops: {} as Record<string, number>,
  /** Days on which the owner narrowed a limit to a loss. */
  narrowed: 0,
  /** Orders that were in the book when a loss ended the run. */
  waitingAtStop: 0,
  /** Processes that started after such a stop, while the markets were still open. */
  startsAfterStop: 0,
  /** Days on which the bot could also switch itself off. */
  switchedOff: 0,
})
type Tally = ReturnType<typeof newTally>

function addTo(total: Tally, tally: Tally): void {
  for (const key of Object.keys(tally) as (keyof Tally)[]) {
    if (key === "stops") continue
    total[key] += tally[key]
  }
  for (const [reason, count] of Object.entries(tally.stops))
    total.stops[reason] = (total.stops[reason] ?? 0) + count
}

/** One process: a trader, its gateway and whether it is still alive. */
interface Process {
  holder: string
  trader: Trader
  life: { isDead: boolean }
  gateways: FlakyGateway[]
}

/** One day. With `loss` the owner narrows that limit during the day to what is lost by then. */
async function run(
  seed: number,
  trouble: Trouble,
  loss?: (typeof LOSS_LIMITS)[number]
): Promise<Tally> {
  const feed = dayOf(seed)
  const random = createRandom(seed * 7_919 + 13)
  const pick = (limit: number): number => Math.floor(random.uniform() * limit)
  const chance = (p: number): boolean => random.uniform() < p
  const tally = newTally()
  /**
   * Promises that were broken while the trader's own code was running. The
   * trader catches what is thrown inside a look, so these are written down
   * here and looked at after every look.
   */
  const broken: string[] = []
  const hold = (ok: boolean, what: string): void => {
    if (ok) return
    broken.push(what)
    throw new Error(what)
  }

  const paper = createPaperExchange({
    account: openAccount(CASH),
    delayMs: pick(900),
  })
  const exchange = createUnreliableExchange(
    paper,
    trouble.line,
    createRandom(seed + 1_000_000)
  )
  /** News that got through while nobody was listening, or before this moment's prices. */
  let waiting: News[] = []
  const line = {
    ...exchange,
    advance(now: number): News[] {
      const news = [...waiting, ...exchange.advance(now)]
      waiting = []
      return news
    },
    // Promise 8, at the line itself: a gateway that was told to stop refuses before this.
    place(request: OrderRequest, ts: number): void {
      hold(
        request.reduceOnly || inStore.stopped === null,
        `${request.clientId} left after a loss had ended the run`
      )
      const position = inStore.state?.account.positions[request.ticker]
      const isExit =
        request.reduceOnly ||
        (position !== undefined && closes(request, position))
      hold(
        isExit || !isHeldBack(),
        `${request.clientId} left on a day whose loss was at its limit`
      )
      exchange.place(request, ts)
    },
    renew(clientId: string, expiresTs: number, ts: number): void {
      hold(inStore.stopped === null, `${clientId} was renewed after the stop`)
      exchange.renew(clientId, expiresTs, ts)
    },
    cancel(clientId: string, ts: number): void {
      canceled.add(clientId)
      exchange.cancel(clientId, ts)
    },
  }
  /** Whether the loss of the day has stood at its limit for so long that nothing may open any more. */
  const isHeldBack = (): boolean =>
    loss?.[0] === "daily_loss" &&
    lostSince !== null &&
    now - lostSince > STOP_WITHIN_MS
  /** Every order that somebody tried to cancel. */
  const canceled = new Set<string>()

  const limits = limitsOf(pick)
  const mode = seed % 2 === 0 ? "paper" : "demo"
  const start = (feed[0]?.now ?? 0) - TICK_MS
  let now = start

  /* The store, and what the test knows to be in it. */

  /** True after the day: nothing fails any more, so that what is still owed can be written. */
  let isCalm = false

  const store = memoryStore()
  const inStore = {
    lease: { holder: "", leaseUntil: 0 },
    state: null as BotSaved | null,
    /** How a loss ended the run, once that is saved. */
    stopped: null as { runId: string; ts: number; reason: LossStop } | null,
    /** Our own ids of the orders that have a line in the signal log. */
    logged: new Set<string>(),
  }
  const remember = (name: string, body: string | Uint8Array): void => {
    const text =
      typeof body === "string" ? body : new TextDecoder().decode(body)
    if (name.endsWith("/state.json")) {
      const state = JSON.parse(text) as BotSaved
      inStore.state = state
      inStore.lease = state.lease
      const { run: last } = state
      if (last?.endedTs != null && isLossStop(last.stopReason))
        inStore.stopped ??= { runId: last.id, ts: now, reason: last.stopReason }
    }
    if (name.includes("/signals/"))
      for (const row of text.split("\n")) {
        if (row === "") continue
        const { line: entry } = JSON.parse(row) as {
          line: { kind: string; order?: { clientId: string } | null }
        }
        if (entry.kind === "signal" && entry.order)
          inStore.logged.add(entry.order.clientId)
      }
  }
  /** The store as one process sees it: it fails now and then, and a dead process cannot reach it. */
  function storeOf(life: Process["life"]): DocumentStore {
    const guard = async <T>(act: () => Promise<T>): Promise<T> => {
      // A dead process does nothing more. What its last look still tries has no effect.
      if (life.isDead) throw new Error("The process is dead.")
      if (isCalm) return act()
      if (chance(trouble.store / 2)) {
        tally.storeFailures++
        throw new Error("The store did not answer.")
      }
      const answer = await act()
      // It did what was asked, and the answer got lost.
      if (chance(trouble.store / 2)) {
        tally.storeFailures++
        throw new Error("The store's answer was lost.")
      }
      return answer
    }
    return {
      kind: "memory",
      read: (name) => guard(() => store.read(name)),
      list: (prefix, next) => guard(() => store.list(prefix, next)),
      remove: (names) => guard(() => store.remove(names)),
      write: (name, body) =>
        guard(async () => {
          const etag = await store.write(name, body)
          remember(name, body)
          return etag
        }),
      compareAndSwap: (name, body, expected) =>
        guard(async () => {
          const etag = await store.compareAndSwap(name, body, expected)
          if (etag === null) return null
          remember(name, body)
          // Between saving an order and sending it: the worst moment to die.
          const isNewOrder =
            name.endsWith("/state.json") &&
            openOrders(inStore.state?.ledger ?? {}).some(
              ({ status, createdTs }) =>
                status === "pending" && createdTs === now
            )
          if (isNewOrder && chance(trouble.crash)) {
            life.isDead = true
            throw new Error("The process died.")
          }
          return etag
        }),
    }
  }

  /* The owner's commands, written with a store that does not fail. */

  const control: Partial<BotControl> = {
    enabled: true,
    mode,
    plan: { kind: "rule", rule: ruleOf(pick), counted: false, checksum: null },
    limits,
    armedTs: start,
    armedUntil: start + 3_600_000,
    flattenOnStop: chance(0.3),
  }
  await changeBotControl(store, OWNER, start, () => control)

  /* The processes */

  const sentIds = new Map<string, number>()
  const history = {
    /** The row of each run as it was saved last, and the trades saved with it. */
    runs: new Map<string, { pnl: number; fees: number; trades: Fill[] }>(),
    orders: new Map<string, string>(),
    fills: new Set<string>(),
  }
  const latest = {
    specs: [] as MarketSpec[],
    quotes: new Map<string, LiveEvent>(),
    books: new Map<string, LiveEvent>(),
  }
  let born = 0

  function spawn(): Process {
    const holder = `p${++born}`
    const life = { isDead: false }
    const gateways: FlakyGateway[] = []
    const { engine } = plainEngine()
    const trader = fedWith(engine, {
      store: storeOf(life),
      viewer: OWNER,
      holder,
      switches: { allowDemo: true },
      paperCash: CASH,
      shiftEndsTs: null,
      timing: TIMING,
      open(_mode, _account, at) {
        const gateway = flakyGateway(line, mode, at)
        const place = gateway.place.bind(gateway)
        gateway.place = (request: OrderRequest) => {
          // A dead process sends nothing.
          if (life.isDead) return new Promise(() => undefined)
          judgeSend(holder, request)
          return place(request)
        }
        // Promise 3 for everything else that leaves.
        const cancel = gateway.cancel.bind(gateway)
        const renew = gateway.renew.bind(gateway)
        const halt = gateway.halt.bind(gateway)
        gateway.cancel = (order) => {
          judgeLease(holder, "a cancel")
          return cancel(order)
        }
        gateway.renew = (order, expiresTs) => {
          judgeLease(holder, "a renewal")
          return renew(order, expiresTs)
        }
        gateway.halt = () => {
          judgeLease(holder, "a stop")
          return halt()
        }
        gateways.push(gateway)
        return {
          gateway,
          advance: (ts) => {
            gateway.advance(ts)
          },
        }
      },
      saveHistory(saved: BotHistory) {
        if (!isCalm && chance(trouble.store))
          return Promise.reject(new Error("The database did not answer."))
        for (const order of saved.orders ?? [])
          history.orders.set(order.clientId, order.status)
        for (const fill of saved.fills ?? []) history.fills.add(fill.id)
        const { id, pnl, fees } = saved.run
        const trades = history.runs.get(id)?.trades ?? []
        for (const fill of saved.fills ?? [])
          if (!trades.some((one) => one.id === fill.id)) trades.push(fill)
        history.runs.set(id, { pnl, fees, trades })
        return Promise.resolve()
      },
    })
    // What the stream has shown so far, as the hub tells a listener that joins late.
    const hello: LiveEvent = {
      type: "hello",
      mode: "socket",
      now,
      lifetimeMs: 3_600_000,
    }
    for (const event of [
      hello,
      { type: "markets", markets: latest.specs } as const,
      ...latest.quotes.values(),
      ...latest.books.values(),
    ])
      trader.hear(event, now)
    return { holder, trader, life, gateways }
  }

  function judgeLease(holder: string, what: string): void {
    const { lease } = inStore
    hold(
      lease.holder === holder && lease.leaseUntil > now,
      `${holder} sent ${what} without the lease`
    )
  }

  /** Promises 1 to 3, at the moment an order leaves. */
  function judgeSend(holder: string, request: OrderRequest): void {
    const { clientId, reduceOnly } = request
    hold(!sentIds.has(clientId), `${clientId} was sent twice`)
    sentIds.set(clientId, now)
    tally.sent++
    const { state, logged } = inStore
    judgeLease(holder, clientId)
    hold(
      state?.ledger[clientId] !== undefined,
      `${clientId} left before it was saved`
    )
    hold(
      reduceOnly || logged.has(clientId),
      `${clientId} left before its signal was in the log`
    )
    const spec = latest.specs.find(({ ticker }) => ticker === request.ticker)
    hold(spec !== undefined && now < spec.closeTs, "an order after the close")
  }

  /** Promises 4 and 5, after every look. */
  function judgeBooks(): void {
    const truth = paper.account()
    const paid = openPositions(truth).reduce((sum, { cost }) => sum + cost, 0)
    must(Number.isSafeInteger(truth.cash) && truth.cash >= 0, "debts")
    must(truth.cash === truth.start + totalPnl(truth) - paid, "cash is off")

    const able = paper
      .openOrders()
      .filter(({ ticker }) => !truth.results[ticker])
    const mine = openOrders(inStore.state?.ledger ?? {})
    const known = new Set(mine.map(({ clientId }) => clientId))
    for (const { clientId } of able)
      must(known.has(clientId), `${clientId} can trade and is out of sight`)

    const risk = totalRisk(openPositions(truth), able, feesOf)
    must(risk <= limits.maxOpenLoss, "too much at risk")
    must(risk - totalPnl(truth) <= limits.maxTotalLoss, "the total loss")
    const today = Math.max(0, -pnlOnDay(truth, now))
    must(risk + today <= limits.maxDailyLoss, "the loss of the day")
    for (const position of Object.values(truth.positions)) {
      const here = able.filter(({ ticker }) => ticker === position.ticker)
      const worst =
        marketRisk(position, here, STANDARD_FEES) +
        position.fees -
        position.realized
      must(worst <= limits.maxMarketLoss, "too much at risk on one market")
    }
    for (const { qty, reduceOnly } of able)
      must(
        reduceOnly || qty <= limits.maxOrderContracts * CONTRACT,
        "an order too large"
      )
    // The best point depends on the order in which trades are booked, so this one goes by the bot's own books.
    const account = inStore.state?.account
    if (!account) return
    const fall =
      totalRisk(openPositions(account), mine, feesOf) + drawdown(account)
    must(
      fall <= limits.maxDrawdown,
      `the fall from the best point: ${fall} of ${limits.maxDrawdown}`
    )
  }

  /* Promise 8: the days with a loss that reaches its limit. */

  /** The limit as the owner has narrowed it. Null before that. */
  let narrowed: number | null = null
  /** Since when a loss has stood at the narrowed limit while the run went on. */
  let lostSince: number | null = null
  let isRestarted = false
  // Numbers of its own, so that all other days stay as they are.
  const narrowsFrom =
    start + Math.floor(createRandom(seed + 2_000_000).uniform() * 60_000)

  /** The owner narrows the limit to what is lost by now, once there is a loss. */
  async function narrow(): Promise<void> {
    const { state } = inStore
    if (!loss || narrowed !== null || now < narrowsFrom) return
    if (!state?.run || state.run.endedTs !== null) return
    const [stop, limit] = loss
    const lost = lossOf(state.account, stop, now)
    if (lost <= 0) return
    narrowed = lost
    tally.narrowed++
    await changeBotControl(store, OWNER, now, () => ({
      limits: { ...limits, [limit]: lost },
    }))
  }

  function judgeStop(alive: readonly Process[]): void {
    const { state, stopped } = inStore
    if (!loss || narrowed === null || !state?.run) return
    if (loss[0] === "daily_loss") {
      const isLost = lossOf(state.account, loss[0], now) >= narrowed
      if (isLost && lostSince === null) tally.heldBack++
      lostSince = isLost ? (lostSince ?? now) : null
      must(
        state.run.stopReason !== "daily_loss",
        "the loss of the day ended the run"
      )
      if (lostSince !== null && now - lostSince > GONE_WITHIN_MS)
        for (const {
          clientId,
          reduceOnly,
          ticker,
          book,
          qty,
        } of paper.openOrders()) {
          const position = state.account.positions[ticker]
          must(
            reduceOnly ||
              (position !== undefined && closes({ book, qty }, position)),
            `${clientId} still waits on a day whose loss was at its limit`
          )
        }
      return
    }
    if (stopped === null) {
      const isLost = lossOf(state.account, loss[0], now) >= narrowed
      lostSince =
        isLost && state.run.endedTs === null ? (lostSince ?? now) : null
      must(
        lostSince === null || now - lostSince <= STOP_WITHIN_MS,
        `the run goes on with a loss at its limit (${loss[0]})`
      )
      return
    }
    must(
      state.run.id === stopped.runId && state.run.endedTs !== null,
      "a run started after a loss had ended the last one"
    )
    must(state.run.stopReason === loss[0], `it ended for ${stopped.reason}`)
    const inBook = paper.openOrders()
    // The look that ends the run asks for everything that waits to be canceled. What left
    // in the same look is the sale of what is held. When the answer to the save got lost,
    // the books are read again first, and then the deadline below counts.
    const isToldNow = alive.some(
      ({ trader }) => trader.state?.run?.endedTs === now
    )
    if (isToldNow)
      for (const { clientId, createdTs } of inBook) {
        if (createdTs === now) continue
        tally.waitingAtStop++
        must(canceled.has(clientId), `${clientId} was not canceled at the stop`)
      }
    if (now > stopped.ts + GONE_WITHIN_MS)
      for (const { clientId, reduceOnly } of inBook)
        must(reduceOnly, `${clientId} still waits long after the stop`)
  }

  let processes: Process[] = [spawn()]

  for (const moment of feed) {
    now = moment.now
    // Orders that arrive by now meet the book as it was before this moment.
    waiting.push(...exchange.advance(now))
    for (const event of moment.events) {
      exchange.push(event, now)
      if (event.type === "markets") latest.specs = event.markets
      if (event.type === "hello") {
        latest.quotes.clear()
        latest.books.clear()
      }
      if (event.type === "quotes")
        for (const quote of event.quotes)
          latest.quotes.set(quote.ticker, { type: "quotes", quotes: [quote] })
      if (event.type === "book") latest.books.set(event.book.ticker, event)
      for (const { trader } of processes) trader.hear(event, now)
    }
    for (const process of processes) {
      await process.trader.look(now)
      // Answers arrive between two looks.
      await new Promise((done) => setImmediate(done))
      must(broken.length === 0, broken[0] ?? "")
    }
    judgeBooks()
    judgeStop(processes)
    await narrow()

    const [first] = processes
    const isAlone = processes.length === 1 && first !== undefined
    if (isAlone && !first.life.isDead && chance(trouble.restart))
      first.life.isDead = true
    // Some seconds after the stop everybody is gone, and a new process finds the books.
    const { stopped } = inStore
    if (stopped !== null && !isRestarted && now >= stopped.ts + 3_000) {
      isRestarted = true
      if (latest.specs.some(({ status }) => status === "open"))
        tally.startsAfterStop++
      for (const { life } of processes) life.isDead = true
    }
    if (processes.some(({ life }) => life.isDead)) {
      tally.deaths++
      processes = processes.filter(({ life }) => !life.isDead)
    }
    processes = processes.filter(({ trader }) => !trader.isGone)
    if (processes.length === 0) {
      const next = spawn()
      processes.push(next)
    } else if (isAlone && processes.length === 1 && chance(trouble.handover)) {
      // The shift is over. The next one is already waiting.
      first.trader.leave()
      const next = spawn()
      processes.push(next)
      tally.handovers++
    }
  }

  // The evening: the store answers again, and whoever is on duty writes down what is still owed.
  isCalm = true
  const isOwed = (): boolean => {
    const { signals, unsaved } = inStore.state ?? {}
    return (
      !signals ||
      !unsaved ||
      signals.outbox.length + unsaved.orders.length + unsaved.fills.length > 0
    )
  }
  for (let tick = 0; tick < 8 || (isOwed() && tick < 60); tick++) {
    now += TICK_MS
    for (const { trader } of processes) {
      await trader.look(now)
      await new Promise((done) => setImmediate(done))
      must(broken.length === 0, broken[0] ?? "")
    }
  }

  /* Promise 6: the end of the day. */

  const end = now
  const lists = exchange.finalLists(end)
  const state = inStore.state
  must(state !== null, "nothing was ever saved")
  const { account, ledger } = state
  const truth = paper.account()
  must(paper.openOrders().length === 0, "an order that outlived its market")
  must(
    openOrders(ledger).length === 0,
    `an order that never ended: ${JSON.stringify(openOrders(ledger)[0])}`
  )
  must(Object.keys(state.results).length === 0, "a result that was not booked")
  for (const { clientId, filledQty, status } of lists.orders) {
    const mine = ledger[clientId]?.order
    must(
      mine?.filledQty === filledQty && mine.status === status,
      `${clientId} ended differently in the books: ${mine?.status} ${mine?.filledQty} against ${status} ${filledQty}`
    )
    if (filledQty > 0) tally.filled++
    if (filledQty > 0 && filledQty < mine.qty) tally.partFilled++
  }
  for (const [clientId, { order }] of Object.entries(ledger)) {
    if (lists.orders.some((one) => one.clientId === clientId)) continue
    // The exchange never took it in, so it cannot have traded.
    must(
      order.status === "rejected" && order.filledQty === 0,
      `${clientId} is ${order.status} in the books and unknown to the exchange`
    )
    tally.turnedDown++
  }

  let cash = CASH
  for (const { ticker, book: side, price, qty, fee } of lists.fills) {
    const sign = side === "bid" ? 1 : -1
    cash -= sign * price * qty + fee
    // In this plain count a NO contract is a YES contract sold: it costs a dollar when YES wins.
    if (truth.results[ticker] === "yes") cash += sign * qty * PRICE_ONE
  }
  must(truth.cash === cash, "the exchange lost count of the money")
  must(account.cash === cash, `the cash differs: ${account.cash} and ${cash}`)
  must(
    totalPnl(account) === cash - CASH,
    `the profit differs: ${totalPnl(account)} and ${cash - CASH}`
  )
  must(openPositions(account).length === 0, "something is still held")
  for (const [ticker, theirs] of Object.entries(truth.positions)) {
    const mine = account.positions[ticker]
    must(
      mine?.qty === theirs.qty && mine.cost === theirs.cost,
      `the position on ${ticker} differs`
    )
    must(mine.fees === theirs.fees, `the fees on ${ticker} differ`)
  }
  // The bot keeps the results of the markets it traded on.
  for (const ticker of Object.keys(account.positions))
    must(
      account.results[ticker] === truth.results[ticker],
      `the result of ${ticker} differs`
    )

  // The history has the last word on every order, and every trade that is in the books.
  must(
    state.unsaved.orders.length + state.unsaved.fills.length === 0,
    "something never reached the history"
  )
  for (const [clientId, { order }] of Object.entries(ledger))
    must(
      history.orders.get(clientId) === order.status,
      `${clientId} is ${order.status} in the books and ${history.orders.get(clientId)} in the history`
    )
  expect([...history.fills].sort()).toEqual([...account.fillIds].sort())

  // The profit of each run is what its own trades brought, whichever run was on at the result.
  for (const [id, run] of history.runs) {
    let own = 0
    for (const { ticker, book: side, price, qty, fee } of run.trades) {
      const sign = side === "bid" ? 1 : -1
      own -= sign * price * qty + fee
      if (truth.results[ticker] === "yes") own += sign * qty * PRICE_ONE
    }
    must(run.pnl === own, `run ${id} made ${own}, and its row says ${run.pnl}`)
    const fees = run.trades.reduce((sum, { fee }) => sum + fee, 0)
    must(run.fees === fees, `run ${id} paid ${fees}, its row says ${run.fees}`)
  }

  // Trades that were never told one by one, and came out of an order's totals after a restart.
  tally.remainders = account.fillIds.filter((id) =>
    id.includes(":rest:")
  ).length

  /* Promise 7: the signal log. */

  const check = checkSignals(
    await readSignalLines(store, OWNER),
    state.signals.head
  )
  must(check.ok, `the signal log is broken: ${check.problem}`)
  must(state.signals.outbox.length === 0, "a line never reached the log")
  const entries = (await readSignals(store, OWNER)).map(({ line: one }) => one)
  const signalOf = new Map<string, number>()
  const filledInLog = new Map<string, number>()
  for (const entry of entries) {
    if (entry.kind === "stop")
      tally.stops[entry.reason] = (tally.stops[entry.reason] ?? 0) + 1
    if (entry.kind === "fill") {
      filledInLog.set(
        entry.clientId,
        (filledInLog.get(entry.clientId) ?? 0) + entry.qty
      )
    }
    if (entry.kind !== "signal") continue
    tally.signals++
    must(entry.ts < entry.closeTs, "a signal dated after its market closed")
    if (!entry.order) {
      tally.refusedSignals++
      continue
    }
    const { clientId } = entry.order
    must(!signalOf.has(clientId), `${clientId} has two lines in the log`)
    signalOf.set(clientId, entry.ts)
    // Written down no later than the order left, and so before anybody could know how it ends.
    const sentAt = sentIds.get(clientId)
    must(
      sentAt === undefined || entry.ts <= sentAt,
      `${clientId} was logged after it left`
    )
  }
  for (const [clientId, { order }] of Object.entries(ledger)) {
    if (order.reduceOnly) continue
    must(signalOf.has(clientId), `${clientId} has no line in the log`)
    must(
      (filledInLog.get(clientId) ?? 0) === order.filledQty,
      `the log has ${filledInLog.get(clientId) ?? 0} of ${clientId} filled, the books ${order.filledQty}`
    )
  }
  // The commands were only ever read: the owner's arm is as it was, unless the bot switched itself off.
  const after = await readBotControl(store, OWNER)
  must(after.control.armedTs === start, "the arm was changed")
  if (inStore.stopped !== null && !after.control.enabled) tally.switchedOff++
  return tally
}

const seeds = Array.from({ length: SEEDS }, (_, seed) => seed + 1)

describe("the trader behind a bad line", () => {
  it(
    `keeps its promises on ${SEEDS} bad days`,
    { timeout: 60_000 + SEEDS * 3_000 },
    async () => {
      const total = newTally()
      const failed: string[] = []
      for (const seed of seeds) {
        try {
          const tally = await run(seed, badDay(createRandom(seed + 500_000)))
          addTo(total, tally)
        } catch (error) {
          failed.push(
            `seed ${seed}: ${error instanceof Error ? error.message : String(error)}`
          )
        }
      }
      process.stderr.write(`bad days: ${JSON.stringify(total)}\n`)
      expect(failed).toEqual([])
      // The checks had something to check.
      expect(total.sent).toBeGreaterThan(SEEDS * 5)
      expect(total.filled).toBeGreaterThan(SEEDS)
      expect(total.signals).toBeGreaterThan(SEEDS)
      if (SEEDS >= 40) {
        expect(total.partFilled).toBeGreaterThan(0)
        expect(total.turnedDown).toBeGreaterThan(0)
        expect(total.deaths).toBeGreaterThan(0)
        expect(total.handovers).toBeGreaterThan(0)
        expect(total.storeFailures).toBeGreaterThan(0)
        expect(total.remainders).toBeGreaterThan(0)
        // A bad line never looks like a difference between the books and the exchange,
        // and a store that does not answer never looks like the owner's stop.
        expect(total.stops.position_mismatch ?? 0).toBe(0)
        expect(total.stops.stopped_by_owner ?? 0).toBe(0)
      }
    }
  )

  it(
    "ends the run when a loss reaches its limit, or holds it back for the day, and a restart changes neither",
    { timeout: 60_000 + SEEDS * 3_000 },
    async () => {
      const total = newTally()
      const failed: string[] = []
      for (const seed of seeds) {
        const loss = LOSS_LIMITS[seed % LOSS_LIMITS.length]
        try {
          const trouble = badDay(createRandom(seed + 500_000))
          const tally = await run(seed, trouble, loss)
          addTo(total, tally)
        } catch (error) {
          failed.push(
            `seed ${seed}: ${error instanceof Error ? error.message : String(error)}`
          )
        }
      }
      process.stderr.write(`loss days: ${JSON.stringify(total)}\n`)
      expect(failed).toEqual([])
      if (SEEDS >= 40) {
        // The promise had something to hold: losses of each kind, orders that waited, and starts afterwards.
        for (const stop of ["total_loss", "drawdown"] as const)
          expect(total.stops[stop] ?? 0, stop).toBeGreaterThan(0)
        expect(total.heldBack).toBeGreaterThan(0)
        expect(total.narrowed).toBeGreaterThan(SEEDS / 4)
        expect(total.waitingAtStop).toBeGreaterThan(0)
        expect(total.startsAfterStop).toBeGreaterThan(SEEDS / 4)
        expect(total.switchedOff).toBeGreaterThan(SEEDS / 4)
      }
    }
  )

  it("loses sight of nothing when the line is good and the process stays up", async () => {
    for (const seed of seeds.slice(0, 10)) {
      const tally = await run(seed, GOOD_DAY)
      expect(tally).toMatchObject({
        turnedDown: 0,
        deaths: 0,
        handovers: 0,
        storeFailures: 0,
        /** Times that the loss of the day reached its limit. */
        heldBack: 0,
        remainders: 0,
      })
      expect(tally.stops.unknown_order ?? 0).toBe(0)
      expect(tally.stops.position_mismatch ?? 0).toBe(0)
      expect(tally.stops.too_many_errors ?? 0).toBe(0)
    }
  })
})
