/**
 * The cash of an account at an exchange, line by line: every fill, every market that paid,
 * every deposit, withdrawal and credit, each with what it did to the cash and what the
 * account held after it. `statement.ts` makes the statement of a period from it.
 *
 * The exchange sets YES and NO of one market off against each other at once: who holds YES
 * and buys NO has sold the YES, and gets the money then and not when the market ends.
 * So a fill is walked against what the subaccount holds there.
 *
 * Kalshi tells what the account holds now and never what it held before, so the balances
 * are worked out backwards from today's cash. What its lists do not explain is therefore
 * in every balance before the first line, and `cashLinesOf` names the amount.
 */
import { paidFor } from "../market"
import type { Ending, Side } from "../market"
import type { BookSide } from "../orders"
import { PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"

/** Who placed an order: one of ktrader's bots, or the owner by hand at the exchange. */
export type PlacedBy = "bot" | "manual"

export interface LedgerFill {
  id: string
  orderId: string
  ticker: string
  book: BookSide
  /** YES price. */
  price: Price
  qty: Qty
  fee: Micros
  maker: boolean
  ts: number
  /** Null is the main one. */
  subaccount: number | null
  /** Null when nobody can tell. */
  by: PlacedBy | null
}

export interface LedgerSettlement {
  ticker: string
  ts: number
  /** Null when the exchange does not say. */
  result: Ending | null
  /** Fees are on the fills alone: a settlement takes none. */
  paid: Micros | null
}

/** How a market ended and when, as the exchange publishes it for everybody. */
export interface MarketEnd {
  result: Ending | null
  ts: number
}

/** `done` is the only state that moved money. */
export type TransferState = "done" | "waiting" | "failed"

export interface LedgerTransfer {
  id: string
  kind: "deposit" | "withdrawal" | "credit"
  ts: number
  /** Above zero. */
  amount: Micros
  /**
   * What the way of paying cost. A deposit arrives less its fee: with that, the cash of an
   * account came out at zero at the same place day after day (119 deposits by card,
   * 2 January 2027). No withdrawal with a fee was seen yet, so one is shown and not taken off.
   */
  fee: Micros
  /** The way of paying, or the reason of a credit. */
  method: string
  state: TransferState
}

export interface AccountLedger {
  fills: readonly LedgerFill[]
  settlements: readonly LedgerSettlement[]
  /** By ticker, for the markets that have no settlement in the list. */
  ends: Readonly<Record<string, MarketEnd>>
  transfers: readonly LedgerTransfer[]
  /** The cash of all subaccounts together, now. Null when it was not read. */
  cash: Micros | null
}

interface Line {
  id: string
  ts: number
  /** What it did to the cash, the fee taken off. */
  cash: Micros
  fee: Micros
  /** The cash after it. Null when today's cash is not known. */
  balance: Micros | null
}

/** One fill, as a trade confirmation says it. */
export interface TradeLine extends Line {
  kind: "trade"
  orderId: string
  ticker: string
  /** `sell` when it gave back contracts that the account held. */
  action: "buy" | "sell"
  side: Side
  qty: Qty
  /** Of one contract of `side`. */
  price: Price
  maker: boolean
  by: PlacedBy | null
}

export interface SettlementLine extends Line {
  kind: "settlement"
  ticker: string
  result: Ending | null
  /** What the account held at the end: YES above zero, NO below. */
  held: Qty
}

export interface TransferLine extends Line {
  kind: LedgerTransfer["kind"]
  amount: Micros
  method: string
  state: TransferState
}

export type CashLine = TradeLine | SettlementLine | TransferLine

export interface CashLines {
  /** The oldest first. */
  lines: CashLine[]
  /**
   * What today's cash holds that no line explains: the balance before the first line.
   * Null when today's cash is not known.
   */
  unexplained: Micros | null
}

const placeOf = ({ subaccount, ticker }: LedgerFill): string =>
  `${subaccount ?? 0}:${ticker}`

/** A fill against what the subaccount holds of the market, YES above zero. */
function tradeLine(held: Qty, fill: LedgerFill): TradeLine {
  const { id, orderId, ticker, ts, qty, fee, maker, by } = fill
  const side: Side = fill.book === "bid" ? "yes" : "no"
  const price = side === "yes" ? fill.price : PRICE_ONE - fill.price
  const other: Side = side === "yes" ? "no" : "yes"
  const closes = Math.min(qty, Math.max(0, side === "yes" ? -held : held))
  // Each contract that closes makes a pair with one that is held, and a pair pays a dollar.
  const cash = closes * (PRICE_ONE - price) - (qty - closes) * price - fee
  const told =
    closes > 0
      ? { action: "sell" as const, side: other, price: PRICE_ONE - price }
      : { action: "buy" as const, side, price }
  return {
    ...{ kind: "trade", id, orderId, ticker, ts, qty, fee, maker, by },
    ...told,
    ...{ cash, balance: null },
  }
}

const payoutOf = (held: Qty, result: Ending): Micros =>
  held > 0 ? held * paidFor("yes", result) : -held * paidFor("no", result)

const ORDER: Record<CashLine["kind"], number> = {
  ...{ deposit: 0, credit: 1, trade: 2, settlement: 3, withdrawal: 4 },
}

/** Every line of the account, the oldest first, with the cash after each. */
export function cashLinesOf(ledger: AccountLedger): CashLines {
  const fills = [...ledger.fills].sort((a, b) => a.ts - b.ts)
  const heldAt = new Map<string, Qty>()
  const heldOn = new Map<string, Qty[]>()
  const lastFill = new Map<string, number>()
  const lines: CashLine[] = []
  for (const fill of fills) {
    const place = placeOf(fill)
    const held = heldAt.get(place) ?? 0
    lines.push(tradeLine(held, fill))
    heldAt.set(place, held + (fill.book === "bid" ? fill.qty : -fill.qty))
    lastFill.set(fill.ticker, fill.ts)
  }
  for (const [place, held] of heldAt) {
    const ticker = place.slice(place.indexOf(":") + 1)
    heldOn.set(ticker, [...(heldOn.get(ticker) ?? []), held])
  }
  const netOf = (ticker: string): Qty =>
    (heldOn.get(ticker) ?? []).reduce((sum, held) => sum + held, 0)
  const payOf = (ticker: string, result: Ending | null): Micros =>
    result === null
      ? 0
      : (heldOn.get(ticker) ?? []).reduce(
          (sum, held) => sum + payoutOf(held, result),
          0
        )

  const settled = new Set<string>()
  ledger.settlements.forEach(({ ticker, ts, result, paid }, at) => {
    const first = !settled.has(ticker)
    settled.add(ticker)
    lines.push({
      ...{ kind: "settlement", id: `${ticker}:${at}`, ticker, ts, result },
      fee: 0,
      // A market that the exchange lists twice is two subaccounts: each row has its own amount.
      held: first ? netOf(ticker) : 0,
      cash: paid ?? (first ? payOf(ticker, result) : 0),
      balance: null,
    })
  })
  // What the list of settlements no longer holds: the market's own result says what it paid.
  for (const [ticker, held] of heldOn) {
    const end = ledger.ends[ticker]
    if (settled.has(ticker) || !end || end.result === null) continue
    if (held.every((one) => one === 0)) continue
    lines.push({
      ...{ kind: "settlement", id: `${ticker}:end`, ticker, fee: 0 },
      ts: Math.max(end.ts, lastFill.get(ticker) ?? end.ts),
      result: end.result,
      held: netOf(ticker),
      cash: payOf(ticker, end.result),
      balance: null,
    })
  }
  for (const { id, kind, ts, amount, fee, method, state } of ledger.transfers) {
    const moved =
      kind === "withdrawal"
        ? -amount
        : kind === "deposit"
          ? amount - fee
          : amount
    lines.push({
      ...{ kind, id, ts, amount, fee, method, state },
      cash: state === "done" ? moved : 0,
      balance: null,
    })
  }

  lines.sort((a, b) => a.ts - b.ts || ORDER[a.kind] - ORDER[b.kind])
  if (ledger.cash === null) return { lines, unexplained: null }
  let balance = ledger.cash
  for (const line of [...lines].reverse()) {
    line.balance = balance
    balance -= line.cash
  }
  return { lines, unexplained: balance }
}
