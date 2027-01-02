/** Runs of a bot as the log and the fills tell them, for tests of what reads them. Nothing in the app imports this. */
import { planFor, SIGNAL_GENESIS } from "../bot"
import type { SignalEntry, SignalLine } from "../bot"
import type { Ending, Side } from "../market"
import { WAITING_AT_TARGET } from "../orders"
import { LEARNED_ODDS } from "../rules/learned-odds"
import { CENT, CONTRACT, DOLLAR, PRICE_ONE } from "../units"
import type { LookedRun } from "./bot-look"
import { runLedger } from "./run-ledger"
import type { LedgerFill } from "./run-ledger"

export const START = Date.UTC(2026, 0, 5)
export const DAY = 86_400_000
export const WINDOW = 900_000
export const WEEK = { fromTs: START, toTs: START + 7 * DAY }
export const SERIES = "KXMADEUP"
export const seriesOf = (ticker: string): string => ticker.split("-")[0] ?? ""

export interface Bought {
  /** The number of the window. */
  at: number
  side?: Side
  /** What the side costs in cents: the best offer at the signal, and the price paid. Null when nothing filled. */
  offer: number
  paid: number | null
  /** The price of the side in the middle, three minutes later. */
  later?: number
  result?: Ending
  maker?: boolean
  /** What the book had on offer there, in contracts. */
  onOffer?: number
  refused?: boolean
  /** The quote three minutes later as it is, in the price of YES, in place of `later`. */
  quote?: [bid: number | null, ask: number | null]
  /** The fee of the purchase, in cents a contract. */
  fee?: number
  /** Sold at the rule's target for so much. */
  target?: number
  /** Its signal is missing in the log. */
  unlogged?: boolean
}

/** Ten contracts an order, no fees unless named, out of an account of $1,000. */
export function runOf(
  id: string,
  bought: readonly Bought[],
  more: Partial<LookedRun> = {}
): LookedRun {
  const lines: SignalLine[] = []
  const fills: LedgerFill[] = []
  const unlogged = new Set<number>()
  const results = new Map<string, Ending>()
  for (const one of bought) {
    const { at, side = "yes", offer, paid, later, result, maker = false } = one
    const closeTs = START + (at + 1) * WINDOW
    const ts = closeTs - 600_000
    const ticker = `${SERIES}-W${at}-00`
    const clientId = `${id}-${ticker}-1`
    const qty = 10 * CONTRACT
    const yes = (cents: number): number =>
      side === "yes" ? cents * CENT : PRICE_ONE - cents * CENT
    const book = side === "yes" ? "bid" : "ask"
    const signal = lines.length + 1
    const fee = (one.fee ?? 0) * CENT * qty
    const sizes = [[yes(offer), (one.onOffer ?? 0) * CONTRACT]] as [
      number,
      number,
    ][]
    lines.push({
      ...{ kind: "signal", ts, runId: id, ticker, closeTs, side },
      reason: "Cheap.",
      quote: {
        ...{ ts, bidQty: 1, askQty: 1 },
        bid: side === "yes" ? yes(offer) - 2 * CENT : yes(offer),
        ask: side === "yes" ? yes(offer) : yes(offer) + 2 * CENT,
      },
      book:
        one.onOffer === undefined
          ? null
          : {
              ts,
              bids: side === "yes" ? [] : sizes,
              asks: side === "yes" ? sizes : [],
            },
      ...{ model: 0.9, blended: 0.9, index: null, worth: 1_000 * DOLLAR },
      order: one.refused
        ? null
        : { clientId, book, price: yes(offer), qty, expiresTs: null },
      refused: one.refused ? "Too late." : null,
    })
    if (result !== undefined) results.set(ticker, result)
    if (paid !== null) {
      const price = yes(paid)
      lines.push({
        ...{ kind: "fill", ts: ts + 1, signal, clientId, price, qty },
        ...{ fee, maker, fillTs: ts + 1 },
      })
      fills.push({
        ...{ runId: id, clientId, ticker, book, price, qty, fee },
        ...{ ts: ts + 1, isSale: false },
      })
    }
    if (one.target !== undefined) {
      const [price, seq] = [yes(one.target), lines.length + 1]
      const sale = `${clientId}-sale`
      const other = book === "bid" ? "ask" : "bid"
      const bought = lines[signal - 1]
      if (bought?.kind !== "signal") throw new Error("No purchase.")
      lines.push({
        ...bought,
        ...{ ts: ts + 2, side: side === "yes" ? "no" : "yes" },
        reason: WAITING_AT_TARGET,
        order: { clientId: sale, book: other, price, qty, expiresTs: null },
      })
      lines.push({
        ...{ kind: "fill", ts: ts + 3, signal: seq, clientId: sale, price },
        ...{ qty, fee: 0, maker: true, fillTs: ts + 3 },
      })
      fills.push({
        ...{ runId: id, clientId: sale, ticker, book: other, price, qty },
        ...{ fee: 0, ts: ts + 3, isSale: true },
      })
    }
    const [bid, ask] =
      one.quote?.map((price) => price && price * CENT) ??
      (later === undefined ? [] : [yes(later), yes(later)])
    if (bid !== undefined && ask !== undefined)
      lines.push({
        ...{ kind: "quote", ts: ts + 180_000, signal, ticker, why: null },
        afterMs: 180_000,
        quote: { ts, bid, bidQty: 1, ask, askQty: 1 },
      })
    if (one.unlogged) unlogged.add(signal)
  }
  const signals = lines
    .map((line, n): SignalEntry => ({
      ...{ seq: n + 1, prev: SIGNAL_GENESIS, hash: SIGNAL_GENESIS, line },
    }))
    .filter(({ seq }) => !unlogged.has(seq))
  return {
    ...{ fromTs: START, toTs: START + 2 * DAY, signals },
    legs: [{ id: null, hash: "one", trades: (series) => series === SERIES }],
    trades: runLedger({
      ...{ runId: id, fills, signals, results },
      plans: new Map([[id, planFor(LEARNED_ODDS)]]),
    }),
    ...more,
  }
}
