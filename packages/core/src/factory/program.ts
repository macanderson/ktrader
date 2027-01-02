/**
 * Replays a program: any code that hears what happened and answers with orders. It is how the judge of
 * the factory (`reading.ts`) runs a candidate that is no JSON rule, and every fake and plant beside it.
 *
 * There is no second engine. Each market that the program trades goes through `startReplay`, with the
 * fills, fees and delays of every backtest. This file only takes the markets in the order of time, and
 * decides what is said when.
 *
 * A program cannot look ahead, because it is never handed a day. It is told things once they are known:
 * a market when it opens, a bar when it has ended, a variable when its row is known, a result
 * `resultWaitMs` after the close. All that is known at a moment is told (`see`) before anything is
 * decided at that moment (`decide`), so a program may set one market against another.
 *
 * What it gets are copies. Writing to them changes nothing here.
 */
import type { BacktestTrade, MarketBars } from "../backtest"
import type { Intent, MarketView } from "../engine"
import type { FeeSchedule, PriceBand } from "../market"
import type { Order, OrderRequest, Position } from "../orders"
import { STANDARD_FEES } from "../risk/account"
import type { Rule } from "../rule"
import { startReplay } from "../sim/replay"
import type { ContractSteps } from "../sim/replay"
import { FINE_TAILS, WHOLE_CENTS, snapDown } from "../ticks"
import { MOST_QTY } from "../units"

/** A market as it opens. `history` and the two numbers of the window before are those of `MarketBars`. */
export interface OpenedMarket extends Pick<
  MarketBars,
  | "ticker"
  | "kind"
  | "openTs"
  | "floorStrike"
  | "capStrike"
  | "stepMs"
  | "expectedMove"
  | "lastWindowSd"
  | "numbers"
> {
  series: string
  /** Null for a kind of market that can close early: the saved moment would then tell how it went. */
  closeTs: number | null
  history: number[]
  /** Set where the market has nightly odds beside the ones that the bars say. */
  hasNightly?: true
  /** Whether the program is asked for orders here. Of the others it only hears. */
  isTraded: boolean
}

/** One bar that has ended. As in `MarketBars`, 0 stands for a price that was not there. */
export interface EndedBar {
  ticker: string
  bar: number
  bid: number
  ask: number
  low: number
  high: number
  odds: number
  bigNet: number
  index: number
}

/** Numbers of the registry of variables (`variables/registry.ts`), by `columnOf`. They stand until the next row of the same market. */
export interface ToldValues {
  /** When a bot has them. */
  ts: number
  /** The market, or the id of an index. */
  ticker: string
  values: Record<string, number | null>
  /** `Registry.id` of the runner that made these numbers. A model takes none without it. */
  registry?: string
}

/** All that has become known since the last one. */
export interface News {
  ts: number
  opened: OpenedMarket[]
  bars: EndedBar[]
  values: ToldValues[]
  results: { ticker: string; result: MarketBars["result"] }[]
}

/** One look at a market that the program trades. */
export interface Look {
  ts: number
  ticker: string
  /** False for a look right after an order of its own traded. No new price is known then. */
  isBarEnd: boolean
  position: Position
  /** Its own orders there that are still out. One that is gone without a fill missed or expired. */
  orders: Order[]
}

export interface Program {
  see(news: News): void
  decide(look: Look): readonly Intent[]
  /** Nothing comes any more, whether the days are over or it broke. */
  end?(): void
}

/** What the program did cannot be replayed. The reading is then "broken". */
export class ProgramError extends Error {
  override name = "ProgramError"
  /** What it had traded until then, in markets that were over. Who breaks has seen those days all the same. */
  trades: BacktestTrade[] = []
}

export interface ProgramRunInput {
  /** The finished markets that it trades. */
  trades: readonly MarketBars[]
  /** Those that it only hears of. */
  reads?: readonly MarketBars[]
  values?: readonly ToldValues[]
  /** Milliseconds from a decision to its effect. */
  delayMs: number
  /** From the close of a market until its result is told. */
  resultWaitMs: number
  /**
   * What it says of its orders. One that says "take" and sends an order that waits is broken: fakes were
   * made for it on the strength of that word (`plantProblem`). One that says "wait" gets no fakes, so it is
   * broken when it sent orders and none of them waited.
   */
  orders: "take" | "wait"
  fees?: FeeSchedule
  bands?: PriceBand[]
}

export interface ProgramRun {
  /** In the order they ended. */
  trades: BacktestTrade[]
  unfilled: number
  missed: number
}

export const seriesOf = (ticker: string): string =>
  ticker.split("-")[0] ?? ticker

export const bandsOf = ({ kind }: Pick<MarketBars, "kind">): PriceBand[] =>
  kind === "updown" ? FINE_TAILS : WHOLE_CENTS

/** Stands where the replay wants a rule. It buys without turns and never decides anything. */
const STAND_IN: Rule = {
  version: 1,
  market: "updown",
  entry: { kind: "always", side: "yes" },
  filters: {
    secondsLeft: { min: 0, max: 900 },
    price: { min: 1, max: 99 },
    maxSpread: 99,
    hours: null,
    skipNews: false,
  },
  order: { kind: "take", maxSlippage: 0 },
  exit: {
    target: null,
    stop: null,
    after: null,
    beforeClose: null,
    onReversal: false,
    targetStyle: "take",
  },
  size: { kind: "contracts", contracts: 1 },
  maxEntries: 1,
  cooldown: 0,
}

const openedOf = (market: MarketBars, isTraded: boolean): OpenedMarket => ({
  ticker: market.ticker,
  series: seriesOf(market.ticker),
  kind: market.kind,
  openTs: market.openTs,
  closeTs: market.kind === "other" ? null : market.closeTs,
  floorStrike: market.floorStrike,
  capStrike: market.capStrike,
  stepMs: market.stepMs,
  expectedMove: market.expectedMove,
  lastWindowSd: market.lastWindowSd,
  ...(market.numbers && { numbers: market.numbers }),
  ...(market.nightly && { hasNightly: true as const }),
  history: [...market.history],
  isTraded,
})

const barOf = (market: MarketBars, bar: number): EndedBar => ({
  ticker: market.ticker,
  bar,
  bid: market.bid[bar] ?? 0,
  ask: market.ask[bar] ?? 0,
  low: market.low[bar] ?? 0,
  high: market.high[bar] ?? 0,
  odds: market.odds[bar] ?? 0,
  bigNet: market.bigNet[bar] ?? 0,
  index: market.index[bar] ?? 0,
})

/** A market that is open. */
interface Live {
  market: MarketBars
  /** The bar that ends next. */
  bar: number
  steps: ContractSteps | null
}

const endOf = ({ market, bar }: Live): number =>
  Math.min(market.closeTs, market.openTs + (bar + 1) * market.stepMs)

/**
 * Throws a `ProgramError` for whatever goes wrong once the days have begun, also for an order that the replay
 * itself cannot take. Any other end would be an answer that nobody counts.
 */
export function runProgram(
  program: Program,
  input: ProgramRunInput
): ProgramRun {
  try {
    return replayed(program, input)
  } finally {
    program.end?.()
  }
}

function replayed(program: Program, input: ProgramRunInput): ProgramRun {
  const { delayMs, resultWaitMs, orders, fees = STANDARD_FEES } = input
  if (!(delayMs >= 0 && resultWaitMs >= 0))
    throw new RangeError("A wait is zero or more.")
  const traded = new Set(input.trades)
  const waiting = [...traded, ...(input.reads ?? [])].sort(
    (a, b) => a.openTs - b.openTs || (a.ticker < b.ticker ? -1 : 1)
  )
  if (new Set(waiting.map(({ ticker }) => ticker)).size < waiting.length)
    throw new Error("Two of these markets have the same name.")
  const values = [...(input.values ?? [])].sort((a, b) => a.ts - b.ts)
  const closed: MarketBars[] = []
  let live: Live[] = []
  let [nextMarket, nextValue, nextResult] = [0, 0, 0]
  const run: ProgramRun = { trades: [], unfilled: 0, missed: 0 }
  const sent = { orders: 0, waiting: 0 }

  function start(market: MarketBars): ContractSteps {
    const bands = input.bands ?? bandsOf(market)
    return startReplay(market, {
      rule: STAND_IN,
      delayMs,
      fees,
      bands,
      trust: [],
      isQuiet: () => false,
      decide: ({ ts, position, orders: out }: MarketView, isBarEnd) => {
        const intents = program.decide({
          ts,
          ticker: market.ticker,
          isBarEnd,
          position: { ...position },
          orders: out.map((order) => ({ ...order })),
        })
        const taken = checked(intents, { market, position, out, bands, orders })
        for (const one of taken)
          if (one.kind === "place") {
            sent.orders++
            if (one.request.postOnly) sent.waiting++
          }
        return taken
      },
    })
  }

  /** Tells and decides all that is next. False when the days are over. */
  function advance(): boolean {
    const ts = Math.min(
      waiting[nextMarket]?.openTs ?? Infinity,
      // A result alone moves no order, so it is told with the next thing that happens.
      ...live.map((one) =>
        Math.min(endOf(one), one.steps?.nextTs() ?? endOf(one))
      )
    )
    if (ts === Infinity) return false

    const news: News = { ts, opened: [], bars: [], values: [], results: [] }
    for (
      let market = closed[nextResult];
      market && market.closeTs + resultWaitMs <= ts;
      market = closed[++nextResult]
    )
      news.results.push({ ticker: market.ticker, result: market.result })
    for (
      let market = waiting[nextMarket];
      market && market.openTs <= ts;
      market = waiting[++nextMarket]
    ) {
      const isTraded = traded.has(market)
      news.opened.push(openedOf(market, isTraded))
      live.push({ market, bar: 0, steps: isTraded ? start(market) : null })
    }
    for (
      let told = values[nextValue];
      told && told.ts <= ts;
      told = values[++nextValue]
    )
      news.values.push({ ...told, values: { ...told.values } })
    for (const one of live)
      if (endOf(one) <= ts) {
        news.bars.push(barOf(one.market, one.bar))
        one.bar++
      }
    program.see(news)

    for (const { steps } of live)
      for (let next = steps?.nextTs(); next != null && next <= ts;) {
        steps?.step()
        next = steps?.nextTs()
      }
    const isOpen = ({ market }: Live): boolean => market.closeTs > ts
    for (const { market, steps } of live.filter((one) => !isOpen(one))) {
      closed.push(market)
      if (!steps) continue
      const { trades, unfilled, missed } = steps.result()
      run.trades.push(...trades)
      run.unfilled += unfilled
      run.missed += missed
    }
    live = live.filter(isOpen)
    return true
  }
  try {
    while (advance());
    if (orders === "wait" && sent.orders > 0 && sent.waiting === 0)
      throw new ProgramError("It said that its orders wait, and none did.")
  } catch (error) {
    const broken =
      error instanceof ProgramError
        ? error
        : new ProgramError(
            `The replay cannot take what it did: ${error instanceof Error ? error.message : "unknown"}`
          )
    broken.trades = run.trades
    throw broken
  }
  run.trades.sort(
    (a, b) =>
      a.exitTs - b.exitTs ||
      a.entryTs - b.entryTs ||
      (a.ticker < b.ticker ? -1 : 1)
  )
  return run
}

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0

/**
 * The orders as the replay can take them. A program is somebody else's code, so nothing in its answer is
 * believed: an order that the exchange would refuse would otherwise trade here.
 */
function checked(
  intents: unknown,
  {
    market,
    position,
    out,
    bands,
    orders,
  }: {
    market: MarketBars
    position: Position
    out: readonly Order[]
    bands: PriceBand[]
    orders: ProgramRunInput["orders"]
  }
): Intent[] {
  if (!Array.isArray(intents))
    throw new ProgramError("Its answer is no list of orders.")
  /** The replay holds one order that is to trade at once, and a second would push it out unseen. */
  let isArriving = out.some(
    ({ postOnly, status }) => !postOnly && status === "pending"
  )
  return intents.map((intent: Partial<Intent> | null): Intent => {
    if (intent?.kind === "cancel" && typeof intent.clientId === "string")
      return { kind: "cancel", clientId: intent.clientId, reason: "" }
    if (intent?.kind !== "place")
      throw new ProgramError("An order is placed or canceled.")
    const asked: Partial<OrderRequest> = intent.request ?? {}
    const {
      ticker,
      book,
      price,
      qty,
      postOnly,
      reduceOnly,
      expiresTs,
      reason,
    } = asked
    if (ticker !== market.ticker)
      throw new ProgramError(
        "It sent an order to a market it was not asked about."
      )
    if (book !== "bid" && book !== "ask")
      throw new ProgramError("An order is a bid or an ask.")
    if (!isCount(price) || snapDown(price, bands) !== price)
      throw new ProgramError("The market does not take this price.")
    if (!isCount(qty) || qty + Math.abs(position.qty) > MOST_QTY)
      throw new ProgramError("The market does not take this size.")
    const leaves = book === "ask" ? position.qty > 0 : position.qty < 0
    if (reduceOnly === true && postOnly === true)
      throw new ProgramError("An order that only closes trades at once.")
    if (reduceOnly === true && !leaves)
      throw new ProgramError("It sells what it does not hold.")
    if (postOnly === true) {
      if (orders === "take")
        throw new ProgramError(
          "It said that its orders do not wait, and one does."
        )
      if (expiresTs != null && !isCount(expiresTs))
        throw new ProgramError("An order ends at a moment.")
    } else {
      if (isArriving)
        throw new ProgramError("It sent an order before the last one arrived.")
      isArriving = true
    }
    return {
      kind: "place",
      request: {
        ticker,
        book,
        price,
        qty,
        tif: postOnly === true ? "gtc" : "ioc",
        postOnly: postOnly === true,
        reduceOnly: reduceOnly === true,
        expiresTs: expiresTs ?? null,
        // A rule tells its own orders apart by these words. They go nowhere else.
        reason: typeof reason === "string" ? reason : "",
      },
    }
  })
}
