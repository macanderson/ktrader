/**
 * Runs the real trader on paper over a day of made-up events, the way `start.ts` runs
 * it: one look after the other, a quarter of a second apart, and a look that takes long
 * delays the next one. Time only moves when this moves it.
 */
import type {
  AccountSettings,
  BotPlan,
  Fill,
  LiveEvent,
  MarketBars,
  Micros,
  Order,
  RiskLimits,
  Rule,
} from "@ktrader/core"
import { edgeFollowing } from "@ktrader/core"
import { isSaleOrder } from "@ktrader/core/orders"
import { rulesOf } from "@ktrader/core/plan-legs"
import type { Tally } from "@ktrader/core/records/turn-counts"
import { openAccount } from "@ktrader/core/risk/account"
import { sinceTurn } from "@ktrader/core/sim/rule-engine"
import type { DocumentStore } from "@ktrader/db"
import { changeBotControl, memoryStore } from "@ktrader/db"

import { legOfOrder } from "../legs"
import { LOOK_EVERY_MS } from "../look-loop"
import { createPaperGateway } from "../paper-gateway"
import { Trader } from "../trader"
import type { TraderOptions } from "../trader"
import { OWNER } from "./bench"
import type { BuyOrder } from "./replay-backtest"
import type { Arrival } from "./replay-feed"
import { MINUTE, SECOND } from "./replay-markets"
import { engineWithOdds } from "./replay-odds"
import type { NightsOf } from "./replay-odds"

/** Far from a turn nothing can happen that the bot decides on, so it looks less often there. That keeps a day short. */
const QUIET_LOOK_MS = 5 * SECOND
const BUSY_BEFORE = 1.5 * SECOND
const BUSY_AFTER = 4.5 * SECOND

/** One line of what the bot said, and when. */
type TraceLine = Parameters<NonNullable<TraderOptions["trace"]>>[0] & {
  ts: number
}

/** One buy of the bot, with what became of it. */
export interface BotOrder extends BuyOrder {
  clientId: string
  /** When it left for the exchange. */
  sentTs: number
  /** How long after its turn it was decided. */
  lateMs: number
}

/** A process that ends and one that takes its place. */
export interface Restart {
  at: number
  /** `handover`: the old one is told to stop, as by an update. `crash`: it is gone without a word. */
  kind: "handover" | "crash"
  /** From the end of the old process to the first look of the new one. */
  downMs: number
}

export interface BotRun {
  arrivals: readonly Arrival[]
  /** Where the odds come from. */
  markets: readonly MarketBars[]
  nightsOf: NightsOf
  plan: BotPlan
  settings: AccountSettings
  limits?: Partial<RiskLimits>
  /** How long after a full quarter of a second its looks come. A look never falls on the turn itself. */
  phaseMs?: number
  /** Whether Kelly stakes follow the edge that the bot's own trades brought in. As in `settings` unless said otherwise. */
  followsEdge?: boolean
  /** From one look to the next. As in `look-loop.ts` unless said otherwise. */
  everyMs?: number
  /** How far the bot's own clock is ahead of the true time. */
  clockAheadMs?: number
  /** Every look is asked for twice in the same moment. */
  looksTwice?: boolean
  restart?: Restart
  /** Other times than the bot has on its own, for example a shorter lease. */
  timing?: TraderOptions["timing"]
  /** Puts something between the bot and its documents, for example a delay. */
  storeOf?: (store: DocumentStore) => DocumentStore
  /** For a store that takes its time: moves the timers of the test by so many milliseconds. */
  passTime?: (ms: number) => Promise<void>
  /**
   * Trades in the mode for real money, against the paper exchange in the place of Kalshi. No order leaves this
   * process. At `at` a person takes `amount` out of the account, which the bot learns from the balance alone.
   */
  withdrawal?: { at: number; amount: Micros }
  /** What our odds do between two bars. They hold unless said otherwise. */
  oddsBetween?: "hold" | "line"
}

export interface BotResult {
  orders: BotOrder[]
  /** What the account is worth when everything has its result. */
  end: number
  /** The bot's own count of the run. */
  counts: Tally
  /** What the bot said it did, and why. */
  trace: TraceLine[]
  trader: Trader
}

const NO_LIMITS: RiskLimits = {
  maxOrderContracts: null,
  maxMarketLoss: null,
  maxOpenLoss: null,
  maxDailyLoss: null,
  maxTotalLoss: null,
  maxDrawdown: null,
  maxOrdersPerMinute: null,
  maxOpenOrders: null,
  // The two technical ones, as every bot has them.
  maxQuoteAgeMs: 5_000,
  minSecondsToClose: 5,
}

/** Whether a look at this moment could decide something, or a restart is about to come. */
function isWatching(
  ts: number,
  rules: readonly Rule[],
  restart: Restart | undefined
): boolean {
  const into = ts % MINUTE
  // A turn that waits at the bid first goes on when that is over.
  const wait = Math.max(
    ...rules.map(({ order }) =>
      order.kind === "take" ? (order.bidFirst ?? 0) * SECOND : 0
    )
  )
  const isNearTurn = into <= BUSY_AFTER + wait || into >= MINUTE - BUSY_BEFORE
  return isNearTurn || (restart !== undefined && restart.at - ts < MINUTE)
}

const settle = (): Promise<void> => new Promise((done) => setImmediate(done))

export async function runBot(run: BotRun): Promise<BotResult> {
  const { arrivals, markets, nightsOf, plan, settings, restart } = run
  const rules = rulesOf(plan)
  const { phaseMs = 90, everyMs = LOOK_EVERY_MS } = run
  const { clockAheadMs = 0, passTime, withdrawal } = run
  const [first, last] = [arrivals[0], arrivals.at(-1)]
  if (!first || !last) throw new Error("There is nothing to run the bot on.")
  const documents = memoryStore()
  const store = run.storeOf?.(documents) ?? documents
  /** What the clock on the bot's computer says at the true time `ts`. */
  const clockAt = (ts: number): number => ts + clockAheadMs

  const orders = new Map<string, BotOrder>()
  const trace: TraceLine[] = []
  let clock = first.at
  let processes = 0
  let heard = 0
  /** What a new process is told when it connects: the list, and the newest price of every contract. */
  const shown = new Map<string, LiveEvent>()

  const open =
    (holder: string): TraderOptions["open"] =>
    (_mode, books, now) => {
      // On paper the bot's books are the account. With real money the exchange has its own.
      const account = withdrawal ? openAccount(settings.start) : books
      const gateway = createPaperGateway({ account, id: holder, now })
      if (withdrawal) {
        const balance = gateway.balance.bind(gateway)
        gateway.balance = async () =>
          (await balance()) - (clock >= withdrawal.at ? withdrawal.amount : 0)
      }
      const place = gateway.place.bind(gateway)
      gateway.place = (request) => {
        const market = markets.find(({ ticker }) => ticker === request.ticker)
        const decided = decidedAt(request.clientId) ?? clockAt(clock)
        const late = sinceTurn(MINUTE, market?.closeTs ?? 0, decided)
        const traded = bot?.trader.state?.run
        const leg = traded ? legOfOrder(traded, request) : null
        orders.set(request.clientId, {
          ...(leg !== null && { leg }),
          clientId: request.clientId,
          ticker: request.ticker,
          ts: decided - late,
          sentTs: clock,
          lateMs: late,
          book: request.book,
          price: request.price,
          qty: request.qty,
          isSale: isSaleOrder(request),
          filledQty: 0,
          filledAt: null,
          fee: 0,
        })
        return place(request)
      }
      gateway.onFill(({ clientId, price, qty, fee }: Fill) => {
        const order = orders.get(clientId)
        if (!order) return
        const before = (order.filledAt ?? 0) * order.filledQty
        order.filledQty += qty
        order.fee += fee
        order.filledAt = (before + price * qty) / order.filledQty
      })
      return {
        gateway,
        quietSinceTs: () => gateway.quietSinceTs,
        left: (book) => gateway.left(book),
        hear: (event, at) => {
          gateway.hear(event, at)
        },
        advance: (at) => {
          gateway.advance(at)
        },
        setBack: (ms) => {
          gateway.setBack(ms)
        },
        settle: (ticker, result, at) => {
          gateway.settle(ticker, result, at)
        },
      }
    }

  const start = () => {
    const holder = `process-${++processes}`
    const engine = engineWithOdds(markets, nightsOf, clock, run.oddsBetween)
    const trader = new Trader({
      store,
      viewer: OWNER,
      holder,
      switches: { allowDemo: false },
      paperCash: settings.start,
      shiftEndsTs: null,
      engine,
      open: open(holder),
      ...(run.timing ? { timing: run.timing } : {}),
      trace: (line) => {
        trace.push({ ...line, ts: clock })
      },
    })
    const hear = (event: LiveEvent): void => {
      engine.push(event)
      trader.hear(event, clockAt(clock))
    }
    for (const event of shown.values()) hear(event)
    return { trader, hear }
  }

  let bot: ReturnType<typeof start> | null = start()
  /** When this order was written into the books, by the bot's own clock. */
  const decidedAt = (clientId: string): number | null => {
    const order: Order | undefined = bot?.trader.state?.ledger[clientId]?.order
    return order ? order.createdTs : null
  }

  await changeBotControl(documents, OWNER, clockAt(clock), () => ({
    enabled: true,
    mode: withdrawal ? "live" : "paper",
    plan,
    limits: { ...NO_LIMITS, ...run.limits },
    money: {
      ...settings.money,
      bankroll: settings.start,
      openedTs: 0,
      edge: {
        ...edgeFollowing(settings.money),
        ...(run.followsEdge !== undefined && { follows: run.followsEdge }),
      },
    },
    armedTs: clockAt(clock),
    armedUntil: null,
    flattenOnStop: false,
  }))

  /** Goes on to `ts` and hands over everything that arrives until then. */
  const goTo = (ts: number): void => {
    for (let next = arrivals[heard]; next && next.at <= ts;) {
      clock = Math.max(clock, next.at)
      const { event } = next
      const about =
        event.type === "quotes" || event.type === "book" ? "price" : ""
      if (event.type === "markets" || about) {
        const key =
          event.type === "book" ? `book ${event.book.ticker}` : event.type
        shown.delete(key)
        shown.set(key, event)
      }
      bot?.hear(event)
      next = arrivals[++heard]
    }
    clock = Math.max(clock, ts)
  }

  /** One look, and all the time that it takes. */
  const look = async (trader: Trader): Promise<void> => {
    const progress = { isDone: false }
    const looks = [trader.look(clockAt(clock))]
    if (run.looksTwice) looks.push(trader.look(clockAt(clock)))
    const all = Promise.all(looks).then(() => {
      progress.isDone = true
    })
    if (!passTime) return all
    await settle()
    while (!progress.isDone) {
      goTo(clock + 10)
      await passTime(10)
      await settle()
    }
  }

  const end = last.at + 10 * SECOND
  let next = first.at + phaseMs
  let waits = restart
  let returnsAt = Infinity
  while (next <= end) {
    goTo(next)
    if (waits && clock >= waits.at) {
      if (waits.kind === "handover" && bot) {
        bot.trader.leave()
        while (!bot.trader.isGone) {
          await look(bot.trader)
          await settle()
          goTo(clock + LOOK_EVERY_MS)
        }
      }
      bot = null
      returnsAt = clock + waits.downMs
      waits = undefined
    }
    if (bot === null && clock >= returnsAt) bot = start()
    const started = clock
    if (bot) {
      await look(bot.trader)
      // Answers of the gateway arrive between two looks.
      await settle()
      // Another look in the same moment, once the first one is over.
      if (run.looksTwice) await look(bot.trader)
    }
    next = Math.max(clock, started + everyMs)
    // The looks it leaves out are the ones where nothing is near, never the first one that is.
    if (bot && !isWatching(started, rules, waits))
      while (
        next + everyMs <= started + QUIET_LOOK_MS &&
        !isWatching(next, rules, waits)
      )
        next += everyMs
    if (passTime && clock < next) {
      const passed = next - clock
      goTo(next)
      await passTime(passed)
    }
  }
  if (!bot) throw new Error("The bot never came back.")
  const { trader } = bot
  const { state } = trader
  if (!state) throw new Error("The bot has no books.")
  return {
    orders: [...orders.values()],
    end: Object.values(state.account.positions).reduce(
      (sum, { cost }) => sum + cost,
      state.account.cash
    ),
    counts: trader.status?.counts?.run ?? {},
    trace,
    trader,
  }
}
