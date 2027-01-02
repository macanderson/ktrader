/**
 * The ledger of a run: each trade with what it paid, what it sold for or that it was held
 * to the close, the edge that the bot saw when it bought, and what it made.
 *
 * One trade is one strategy on one side of one contract market, however many orders and
 * fills went into it. A bot that buys YES and later NO there has two trades: only an order
 * that closes a position is a sale (`isSaleOrder` in `orders.ts`).
 *
 * Prices are those of the side that was bought. Profit is after fees everywhere.
 *
 * What the coin cost at the buy and how far that was from the strike are in `spot` and
 * `gap`: `position-marks.ts` has the arithmetic.
 */
import type { BotPlan, SignalEntry } from "../bot"
import { signalCosts } from "../bot"
import { paidFor } from "../market"
import type { Ending, Side } from "../market"
import type { Fill } from "../orders"
import { legIdOf, legsOf } from "../plan-legs"
import { onYesScale } from "../rules/side"
import { PRICE_ONE } from "../units"
import type { Micros, Qty } from "../units"
import { type BotTrade, type TradeStats, tradeStats } from "./bot-trades"
import { type StrikeEdges, type StrikeGap, strikeGap } from "./position-marks"

export interface LedgerFill extends Pick<
  Fill,
  "clientId" | "ticker" | "book" | "price" | "qty" | "fee" | "ts"
> {
  runId: string
  /** Its order closed a position: `isSaleOrder`. */
  isSale: boolean
}

/** One side of a trade: everything that was bought, or everything that was sold. */
export interface LedgerSide {
  qty: Qty
  /** The average for one contract, in price units, without the fee. */
  price: number
  /** Price times contracts. */
  value: Micros
  fees: Micros
  /** The first and the last fill. */
  fromTs: number
  toTs: number
}

export interface LedgerTrade {
  ticker: string
  /** The strategy of the run (`PlanLeg.id`). Null in a run of one rule. */
  leg: string | null
  side: Side
  bought: LedgerSide
  /** Null when nothing was sold before the close. */
  sold: LedgerSide | null
  /** Contracts that were held to the close, or still are. */
  held: Qty
  /**
   * `open`: some of it waits for its result. `held`: all of it went to the close. `sold`:
   * none did. `partly_sold`: one part was sold and the other went to the close.
   */
  end: "open" | "held" | "sold" | "partly_sold"
  closeTs: number | null
  /** Null while it is not known. */
  result: Ending | null
  /** What the held contracts paid at the close. Null while it is not known. */
  payout: Micros | null
  fees: Micros
  /** Null while some of it is open. */
  pnl: Micros | null
  /** The chance that the side wins, 0 to 1, by the odds of ours that the strategy goes by, when it bought. Null where the strategy goes by no odds, or when the log does not tell. */
  odds: number | null
  /** The edge at the trade: what the odds said a contract is worth, minus what it cost with its fee, in price units. */
  edge: number | null
  /** What the price of the side was three minutes after the trade, minus what a contract cost with its fee. */
  gain3m: number | null
  /** What the coin cost when the bot bought, in dollars, averaged by the contracts of each order. Null where the log does not tell. */
  spot: number | null
  /** Between which prices of the coin YES wins. Null where nobody knows the strike. */
  strike: StrikeEdges | null
  /** How far `spot` was from the strike. Null without one of the two. */
  gap: StrikeGap | null
}

export interface LedgerInputs {
  runId: string
  /** The fills of this run, and those of the same bot's other runs on the same markets: a stop can sell what an earlier run bought. */
  fills: readonly LedgerFill[]
  /** What each run in `fills` traded. */
  plans: ReadonlyMap<string, BotPlan>
  /** The lines of the signal log about this run. */
  signals: readonly SignalEntry[]
  results: ReadonlyMap<string, Ending>
  /** The strikes that are known, by market. Left out, none is. */
  strikes?: ReadonlyMap<string, StrikeEdges>
}

interface Lot extends Pick<LedgerTrade, "ticker" | "leg" | "side"> {
  runId: string
  bought: LedgerSide
  sold: LedgerSide | null
  /** The orders that bought it, each with how many contracts it brought and what they cost with fees. */
  orders: Map<string, { qty: Qty; cost: Micros }>
}

const grown = (
  side: LedgerSide | null,
  qty: Qty,
  value: Micros,
  fees: Micros,
  ts: number
): LedgerSide => {
  const total = (side?.qty ?? 0) + qty
  const worth = (side?.value ?? 0) + value
  return {
    qty: total,
    price: total === 0 ? 0 : worth / total,
    value: worth,
    fees: (side?.fees ?? 0) + fees,
    fromTs: Math.min(side?.fromTs ?? ts, ts),
    toTs: Math.max(side?.toTs ?? ts, ts),
  }
}

const heldOf = ({ bought, sold }: Lot): Qty => bought.qty - (sold?.qty ?? 0)

/**
 * Puts the fills together into lots. A sale that names a strategy takes what the strategy of
 * that name bought, in any run of the bot. A sale of a run that trades several strategies
 * names none of them when it closes everything at once. It is shared out as the bot's own
 * books do that: in the order of the set, each with what this run bought first, then to
 * whoever else of the bot held something there. What it took beyond that was nobody's here.
 */
function lotsOf({ fills, plans }: LedgerInputs): Lot[] {
  const lots: Lot[] = []
  const isSet = (runId: string): boolean => plans.get(runId)?.kind === "set"
  for (const fill of [...fills].sort((a, b) => a.ts - b.ts)) {
    const { runId, clientId, ticker, book, qty, fee, ts } = fill
    const leg = isSet(runId) ? legIdOf(clientId, runId, ticker) : null
    if (!fill.isSale) {
      const side: Side = book === "bid" ? "yes" : "no"
      const value = onYesScale(side, fill.price) * qty
      const known = lots.find(
        (lot) =>
          lot.runId === runId &&
          lot.leg === leg &&
          lot.ticker === ticker &&
          lot.side === side
      )
      const lot: Lot = known ?? {
        ...{ runId, leg, ticker, side, sold: null, orders: new Map() },
        bought: { qty: 0, price: 0, value: 0, fees: 0, fromTs: ts, toTs: ts },
      }
      if (!known) lots.push(lot)
      lot.bought = grown(lot.bought, qty, value, fee, ts)
      const order = lot.orders.get(clientId) ?? { qty: 0, cost: 0 }
      order.qty += qty
      order.cost += value + fee
      lot.orders.set(clientId, order)
      continue
    }
    // Selling YES is an order on the ask, and buying YES back sells NO.
    const side: Side = book === "ask" ? "yes" : "no"
    const plan = plans.get(runId)
    const order = plan ? legsOf(plan, {}).map(({ id }) => id) : []
    const place = (lot: Lot): number =>
      order.includes(lot.leg) ? order.indexOf(lot.leg) : order.length
    const holders = lots
      .filter(
        (lot) =>
          lot.ticker === ticker &&
          lot.side === side &&
          heldOf(lot) > 0 &&
          (leg === null || lot.leg === leg)
      )
      .sort(
        (a, b) =>
          place(a) - place(b) ||
          Number(b.runId === runId) - Number(a.runId === runId)
      )
    let left = { qty, fee }
    for (const lot of holders) {
      const part = Math.min(left.qty, heldOf(lot))
      if (part <= 0) continue
      const fees = Math.floor((left.fee * part) / left.qty)
      const value = onYesScale(side, fill.price) * part
      lot.sold = grown(lot.sold, part, value, fees, ts)
      left = { qty: left.qty - part, fee: left.fee - fees }
    }
  }
  return lots
}

type Odds = "blended" | "model"

/** What the log says of each order: our two odds of the side it bought, when its market closes, the price three minutes later, and what the coin cost. */
interface Seen {
  odds: Readonly<Record<Odds, number | null>>
  closeTs: number
  gain3m: number | null
  index: number | null
}

function seenOf(signals: readonly SignalEntry[]): Map<string, Seen> {
  const gains = new Map(
    signalCosts(signals).map(({ seq, gain3m }) => [seq, gain3m])
  )
  const bySignal = new Map<number, Seen>()
  const seen = new Map<string, Seen>()
  for (const { seq, line } of signals) {
    if (line.kind === "signal") {
      const ofSide = (yes: number | null): number | null =>
        yes === null || line.side === "yes" ? yes : 1 - yes
      const one: Seen = {
        odds: { blended: ofSide(line.blended), model: ofSide(line.model) },
        closeTs: line.closeTs,
        gain3m: gains.get(seq) ?? null,
        index: line.index,
      }
      bySignal.set(seq, one)
      if (line.order) seen.set(line.order.clientId, one)
    }
    // An order that was renewed has an id of its own, and points back at the signal.
    if (line.kind === "fill" || line.kind === "order") {
      const one = bySignal.get(line.signal)
      if (one) seen.set(line.clientId, one)
    }
  }
  return seen
}

/** The average of a number that is known for some of the orders, by contracts. Null when it is known for none. */
function averageOf(
  lot: Lot,
  valueOf: (
    clientId: string,
    order: { qty: Qty; cost: Micros }
  ) => number | null
): number | null {
  let qty = 0
  let sum = 0
  for (const [clientId, order] of lot.orders) {
    const value = valueOf(clientId, order)
    if (value === null) continue
    qty += order.qty
    sum += value * order.qty
  }
  return qty === 0 ? null : sum / qty
}

/**
 * The odds that the strategy of a lot bought by. A signal line has both of ours, whatever the
 * strategy goes by: the blended ones lie near the price, so they show next to no edge for a
 * strategy that bought by the model's own. Where nobody knows the strategy any more, the
 * blended ones are taken, as most go by them.
 */
function oddsBoughtBy(
  { runId, leg }: Lot,
  plans: LedgerInputs["plans"]
): (odds: Seen["odds"]) => number | null {
  const plan = plans.get(runId)
  const entry =
    plan && legsOf(plan, {}).find(({ id }) => id === leg)?.rule.entry
  if (entry && entry.kind !== "edge") return () => null
  return entry?.odds === "model"
    ? ({ model }) => model
    : ({ blended, model }) => blended ?? model
}

function tradeOfLot(
  lot: Lot,
  plans: LedgerInputs["plans"],
  seen: ReadonlyMap<string, Seen>,
  results: ReadonlyMap<string, Ending>,
  strikes: ReadonlyMap<string, StrikeEdges>
): LedgerTrade {
  const { ticker, leg, side, bought, sold } = lot
  const held = heldOf(lot)
  const result = results.get(ticker) ?? null
  const payout =
    held === 0 ? 0 : result === null ? null : held * paidFor(side, result)
  const fees = bought.fees + (sold?.fees ?? 0)
  const boughtBy = oddsBoughtBy(lot, plans)
  const oddsOf = (clientId: string): number | null => {
    const one = seen.get(clientId)
    return one ? boughtBy(one.odds) : null
  }
  const spot = averageOf(lot, (clientId) => seen.get(clientId)?.index ?? null)
  const strike = strikes.get(ticker) ?? null
  return {
    ...{ ticker, leg, side, bought, sold, held, result, payout, fees },
    end:
      held === 0
        ? "sold"
        : result === null
          ? "open"
          : sold === null
            ? "held"
            : "partly_sold",
    closeTs:
      [...lot.orders.keys()].map((id) => seen.get(id)?.closeTs).find(Boolean) ??
      null,
    pnl:
      payout === null
        ? null
        : payout + (sold?.value ?? 0) - bought.value - fees,
    odds: averageOf(lot, oddsOf),
    edge: averageOf(lot, (clientId, { qty, cost }) => {
      const odds = oddsOf(clientId)
      return odds === null ? null : odds * PRICE_ONE - cost / qty
    }),
    gain3m: averageOf(lot, (clientId) => seen.get(clientId)?.gain3m ?? null),
    ...{ spot, strike, gap: strike && strikeGap(spot, strike) },
  }
}

/** The trades of a run, the newest first. */
export function runLedger(inputs: LedgerInputs): LedgerTrade[] {
  const seen = seenOf(inputs.signals)
  return lotsOf(inputs)
    .filter(({ runId }) => runId === inputs.runId)
    .map((lot) =>
      tradeOfLot(
        lot,
        inputs.plans,
        seen,
        inputs.results,
        inputs.strikes ?? new Map()
      )
    )
    .sort((a, b) => b.bought.toTs - a.bought.toTs)
}

export interface LedgerTotals {
  /** Wins, losses, fees, profit factor and streaks of the trades that are over. */
  stats: TradeStats
  /** Of `stats.settled`: how many went to the close with all they had, and how many sold something. */
  heldToClose: number
  sold: number
  /** The trades that wait for a result, and what they cost. */
  open: { trades: number; paid: Micros }
  /** The edge at the trade and the odds, for a contract of the trades that are over. Null where none is known. */
  edge: number | null
  odds: number | null
  /** What the trades that are over would have made if every edge had come true, and what those same trades made. */
  byEdge: { expected: Micros; made: Micros } | null
  gain3m: number | null
  /** The deepest fall of the profit from a top it had reached, trade by trade. */
  maxDrawdown: Micros
  /** The profit after each trade that is over, the first one first. */
  curve: { ts: number; pnl: Micros }[]
}

/** When a trade was over: with its last sale, or with its market. */
export const overTs = ({ end, sold, closeTs, bought }: LedgerTrade): number =>
  end === "sold" && sold ? sold.toTs : (closeTs ?? bought.toTs)

const asBotTrade = ({
  ticker,
  side,
  bought,
  fees,
  result,
  pnl,
}: LedgerTrade): BotTrade => ({
  ...{ ticker, side, fees, result, pnl },
  ts: bought.toTs,
  qty: bought.qty,
  paid: bought.value,
  price: Math.round(bought.price),
})

const averageByQty = (
  trades: readonly LedgerTrade[],
  valueOf: (trade: LedgerTrade) => number | null
): number | null => {
  let qty = 0
  let sum = 0
  for (const trade of trades) {
    const value = valueOf(trade)
    if (value === null) continue
    qty += trade.bought.qty
    sum += value * trade.bought.qty
  }
  return qty === 0 ? null : sum / qty
}

export function ledgerTotals(trades: readonly LedgerTrade[]): LedgerTotals {
  const over = trades
    .filter((trade): trade is LedgerTrade & { pnl: Micros } => {
      return trade.pnl !== null
    })
    // Two trades of one market, or of one hour, are over at the same moment.
    .sort((a, b) => overTs(a) - overTs(b) || a.bought.toTs - b.bought.toTs)
  const open = trades.filter(({ pnl }) => pnl === null)
  const curve: LedgerTotals["curve"] = []
  let [pnl, top, maxDrawdown] = [0, 0, 0]
  for (const trade of over) {
    pnl += trade.pnl
    top = Math.max(top, pnl)
    maxDrawdown = Math.max(maxDrawdown, top - pnl)
    curve.push({ ts: overTs(trade), pnl })
  }
  const known = over.filter(({ edge }) => edge !== null)
  return {
    stats: tradeStats(trades.map(asBotTrade)),
    heldToClose: over.filter(({ end }) => end === "held").length,
    sold: over.filter(({ end }) => end !== "held").length,
    open: {
      trades: open.length,
      paid: open.reduce((sum, { bought }) => sum + bought.value, 0),
    },
    edge: averageByQty(over, ({ edge }) => edge),
    odds: averageByQty(over, ({ odds }) => odds),
    byEdge:
      known.length === 0
        ? null
        : {
            expected: Math.round(
              known.reduce(
                (sum, { edge, bought }) => sum + (edge ?? 0) * bought.qty,
                0
              )
            ),
            made: known.reduce((sum, trade) => sum + trade.pnl, 0),
          },
    gain3m: averageByQty(over, ({ gain3m }) => gain3m),
    maxDrawdown,
    curve,
  }
}
