/**
 * A rule of the search in the real backtest (`sim/replay.ts`): the same look, and then
 * every order, fill, fee and settlement as the backtest does them. Any rule can go
 * through it, also one that no strategy rule can say, because the replay takes its
 * decisions from outside (`ReplaySettings.decide`).
 *
 * Three answers. The plain replay has to make the trades that the search counted. The
 * hard one sends every order a second later and lets none fill at a price that was gone by
 * the next bar. And the same trades are priced again with every fill worse, by one step of
 * the price and by a whole cent.
 */
import type { BacktestStats, BacktestTrade, MarketBars } from "../backtest"
import type { Intent, MarketView } from "../engine"
import type { Rule } from "../rule"
import { onYesScale } from "../rules/side"
import { withWorseFills } from "../sim/robust"
import { startReplay } from "../sim/replay"
import { summarize } from "../sim/stats"
import { newYorkDay } from "../time"
import { CENT, CONTRACT, PRICE_ONE, priceFromCents } from "../units"
import type { Price, Qty } from "../units"
import { hasBit } from "./bits"
import type { Looks, RowSide } from "./looks"
import { bidAt, offerAt } from "./looks"
import { wantsOut } from "./outcomes"
import type { SearchRule } from "./rule"
import type { DaySpan, Scorer } from "./score"

/** Stands in for the rule where the replay asks for one. Nothing of it decides. */
const STAND_IN: Rule = {
  version: 1,
  market: "updown",
  entry: { kind: "always", side: "yes" },
  filters: {
    secondsLeft: { min: 0, max: 900 },
    price: { min: 0.1, max: 99.9 },
    maxSpread: 100,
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
  maxEntries: 99,
  cooldown: 0,
}

/** How long the order of a bot that buys at once stays out. */
const ORDER_LIFE_MS = 4_000
/** How much later the hard case sends its orders. */
const LATER_MS = 1_000
/** The smallest step of a price below 10 and above 90 cents. */
const FINE_STEP: Price = 10

/**
 * The trades of a rule in the replay, in the order they ended. A rule whose orders wait is
 * refused: its fills cannot be confirmed on bars.
 */
export function replayed(
  looks: Looks,
  scorer: Scorer,
  rule: SearchRule,
  { from, to }: DaySpan,
  isHard: boolean,
  qty: Qty = CONTRACT
): BacktestTrade[] {
  if (rule.order.kind === "wait")
    throw new Error("Bars do not say what an order that waits would get.")
  const { each, stepMs, delayMs, fees, bands, markets, dayOf } = looks
  const rows = scorer.rowsOf(rule.when).slice()
  const trades: BacktestTrade[] = []
  markets.forEach((market, at) => {
    const wanted = Array.from({ length: each }, (_, look): RowSide | null => {
      const place = at * each + look
      const day = dayOf[place] ?? 0
      if (day < from || day >= to) return null
      return hasBit(rows, place * 2)
        ? 0
        : hasBit(rows, place * 2 + 1)
          ? 1
          : null
    })
    if (wanted.every((side) => side === null)) return
    const steps = startReplay(market, {
      rule: STAND_IN,
      delayMs: isHard ? delayMs + LATER_MS : delayMs,
      fees,
      bands,
      trust: [],
      isQuiet: () => false,
      ...(isHard && { gone: "by the next bar" as const }),
      decide: decider(rule, market, wanted, stepMs, qty),
    })
    while (steps.nextTs() !== null) steps.step()
    trades.push(...steps.result().trades)
  })
  return trades.sort((a, b) => a.exitTs - b.exitTs)
}

/** What the rule does at each look of one market. */
function decider(
  { exit, most }: SearchRule,
  bars: MarketBars,
  wanted: readonly (RowSide | null)[],
  stepMs: number,
  qty: Qty
): (view: MarketView, isBarEnd: boolean) => readonly Intent[] {
  let sent = 0
  let isLeaving = false
  let isDone = false
  let boughtTs = 0
  return ({ ts, position, orders }, isBarEnd) => {
    const look = Math.round((ts - bars.openTs) / stepMs) - 1
    if (!isBarEnd || orders.length > 0 || look >= wanted.length) return []
    const held = Math.abs(position.qty)
    if (held > 0) {
      const side: RowSide = position.qty > 0 ? 0 : 1
      const bid = bidAt(bars, look, side)
      const paid = position.cost / held
      isLeaving ||= wantsOut(exit, paid, bid, ts - boughtTs, bars.closeTs - ts)
      const isUp =
        exit.target !== null && bid >= paid + priceFromCents(exit.target)
      if (isLeaving || isUp) {
        if (bid === 0) return []
        isDone = true
        return [order(bars.ticker, side, bid, held, ts, false)]
      }
    }
    const side = wanted[look] ?? null
    if (side === null || isDone || sent >= most) return []
    sent++
    boughtTs = ts
    return [order(bars.ticker, side, offerAt(bars, look, side), qty, ts, true)]
  }
}

const order = (
  ticker: string,
  side: RowSide,
  price: Price,
  qty: Qty,
  ts: number,
  isBuy: boolean
): Intent => ({
  kind: "place",
  request: {
    ticker,
    book: isBuy === (side === 0) ? "bid" : "ask",
    price: onYesScale(side === 0 ? "yes" : "no", price),
    qty,
    tif: isBuy ? "gtc" : "ioc",
    postOnly: false,
    reduceOnly: !isBuy,
    expiresTs: isBuy ? ts + ORDER_LIFE_MS : null,
    reason: "The search replays this rule.",
  },
})

/** What a fill is worse by when it is one step of the price worse. */
const stepAt = (price: Price): Price =>
  price < 10 * CENT || price > PRICE_ONE - 10 * CENT ? FINE_STEP : CENT

export interface Confirmed {
  plain: BacktestStats
  /** Later orders, and none at a price that was gone by the next bar. */
  late: BacktestStats
  /** Every fill worse: by one step of the price, and by a whole cent. */
  stepWorse: BacktestStats
  centWorse: BacktestStats
  halves: [BacktestStats, BacktestStats]
}

export function confirmed(
  looks: Looks,
  scorer: Scorer,
  rule: SearchRule,
  span: DaySpan
): Confirmed {
  const plain = replayed(looks, scorer, rule, span, false)
  const middle = looks.days[Math.floor((span.from + span.to) / 2)] ?? ""
  const isEarly = ({ entryTs }: BacktestTrade): boolean =>
    newYorkDay(entryTs) < middle
  return {
    plain: summarize(plain),
    late: summarize(replayed(looks, scorer, rule, span, true)),
    stepWorse: summarize(
      plain.flatMap((trade) =>
        withWorseFills([trade], stepAt(trade.entryPrice))
      )
    ),
    centWorse: summarize(withWorseFills(plain)),
    halves: [
      summarize(plain.filter(isEarly)),
      summarize(plain.filter((trade) => !isEarly(trade))),
    ],
  }
}
