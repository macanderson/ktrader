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
 * in every balance before the first line, and `cashLinesOf` names the amount. What changed
 * later between two readings without a line is a line of its own, `unexplained`.
 */
import { paidFor } from "../market"
import type { Ending, Side } from "../market"
import type { BookSide } from "../orders"
import { newYorkDay } from "../time"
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
  /**
   * The bot that placed it, by its id. Null for a fill of no bot. Left out where nobody
   * asked: then a market is one trade, whoever traded it.
   */
  bot?: string | null
  /** The name of the strategy that placed it. Null when it is not known. */
  strategy?: string | null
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

/**
 * `done` is the only state that moved money. `returned` is a deposit that the bank took
 * back: it did not stay, so it is in no sum.
 */
export type TransferState = "done" | "waiting" | "failed" | "returned"

/**
 * `move` is cash that went from one part of the account to another. `start` is the play
 * money that a paper account began with.
 */
export type TransferKind =
  "deposit" | "withdrawal" | "credit" | "interest" | "move" | "start"

/** Who says it: the exchange, the owner who typed or imported it, or ktrader, which worked it out. */
export type TransferSource = "exchange" | "entered" | "worked_out"

export interface LedgerTransfer {
  id: string
  kind: TransferKind
  ts: number
  /** Above zero. */
  amount: Micros
  /**
   * What the way of paying cost. A deposit arrives less its fee: with that, the cash of an
   * account came out at zero wherever the account was empty (deposits by card, 2 January
   * 2027). No withdrawal with a fee was seen yet, so one is shown and not taken off.
   */
  fee: Micros
  /** The way of paying, or the reason of a credit. */
  method: string
  state: TransferState
  /** Of a move: whether the cash of this account got more or less of it. Left out when it stayed in the account. */
  way?: "in" | "out"
  /** Left out: the exchange. */
  source?: TransferSource
}

/** What the exchange said the cash was at a moment. */
export interface CashLook {
  ts: number
  cash: Micros
}

export interface AccountLedger {
  fills: readonly LedgerFill[]
  settlements: readonly LedgerSettlement[]
  /** By ticker, for the markets that have no settlement in the list. */
  ends: Readonly<Record<string, MarketEnd>>
  transfers: readonly LedgerTransfer[]
  /** The cash of all subaccounts together, now. Null when it was not read. */
  cash: Micros | null
  /** What earlier readings found. Cash that changed between two of them without a line is unexplained. */
  looks?: readonly CashLook[]
  /** The lists that could not be read, and what the exchange answered. The statement names them. */
  unread?: readonly { list: string; problem: string }[]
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
  kind: TransferKind | "unexplained"
  amount: Micros
  method: string
  state: TransferState
  source: TransferSource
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
  ...{
    unexplained: -2,
    start: -1,
    deposit: 0,
    credit: 1,
    interest: 1,
    move: 1,
  },
  ...{ trade: 2, settlement: 3, withdrawal: 4 },
}

/** What a transfer did to the cash once it is done. */
const movedBy = ({ kind, amount, fee, way }: LedgerTransfer): Micros => {
  if (kind === "withdrawal") return -amount
  if (kind === "deposit") return amount - fee
  if (kind === "move")
    return way === undefined ? 0 : way === "in" ? amount : -amount
  return amount
}

/**
 * A reading of the cash counts only when nothing moved for this long before and after it:
 * the exchange writes a fill down a moment before or after the cash moves.
 */
const QUIET_MS = 10 * 60_000

/** An amount that no list explains, as a line of its own. */
export const unexplainedLine = (ts: number, amount: Micros): TransferLine => ({
  ...{ kind: "unexplained", id: `unexplained:${ts}`, ts },
  ...{ cash: amount, amount: Math.abs(amount), fee: 0, method: "" },
  ...{ state: "done", source: "worked_out", balance: null },
})

/** Where the cash changed between two quiet readings by more or less than the lines between them say. */
function gapsBetween(
  looks: readonly CashLook[],
  lines: readonly CashLine[]
): TransferLine[] {
  const moved = lines
    .filter(({ cash }) => cash !== 0)
    .sort((a, b) => a.ts - b.ts)
  const gaps: TransferLine[] = []
  let next = 0
  let said = 0
  let last: CashLook | null = null
  for (const look of [...looks].sort((a, b) => a.ts - b.ts)) {
    for (; (moved[next]?.ts ?? Infinity) <= look.ts; next += 1)
      said += moved[next]?.cash ?? 0
    const isQuiet =
      look.ts - (moved[next - 1]?.ts ?? -Infinity) >= QUIET_MS &&
      (moved[next]?.ts ?? Infinity) - look.ts >= QUIET_MS
    if (!isQuiet) continue
    const gap: Micros = last === null ? 0 : look.cash - last.cash - said
    if (gap !== 0) gaps.push(unexplainedLine(look.ts, gap))
    last = look
    said = 0
  }
  return gaps
}

/**
 * An entered line has a day and no time. Where the cash changed by the very same amount on that
 * day without a line, that is its moment: at any other, both ends of the wait would be unexplained.
 */
function enteredInPlace(
  looks: readonly CashLook[],
  lines: readonly CashLine[]
): CashLine[] {
  const isEntered = (line: CashLine): line is TransferLine =>
    "source" in line && line.source === "entered" && line.cash !== 0
  if (looks.length === 0 || !lines.some(isEntered)) return [...lines]
  const free = gapsBetween(
    looks,
    lines.filter((line) => !isEntered(line))
  )
  return lines.map((line) => {
    if (!isEntered(line)) return line
    const at = free.findIndex(
      ({ cash, ts }) =>
        cash === line.cash && newYorkDay(ts) === newYorkDay(line.ts)
    )
    const [gap] = at === -1 ? [] : free.splice(at, 1)
    return gap ? { ...line, ts: gap.ts } : line
  })
}

/** Every line of the account, the oldest first, with the cash after each. */
export function cashLinesOf(ledger: AccountLedger): CashLines {
  const fills = [...ledger.fills].sort((a, b) => a.ts - b.ts)
  const heldAt = new Map<string, Qty>()
  const heldOn = new Map<string, Qty[]>()
  const lastFill = new Map<string, number>()
  let lines: CashLine[] = []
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
  for (const transfer of ledger.transfers) {
    const { id, kind, ts, amount, fee, method, state } = transfer
    lines.push({
      ...{ kind, id, ts, amount, fee, method, state },
      source: transfer.source ?? "exchange",
      cash: state === "done" ? movedBy(transfer) : 0,
      balance: null,
    })
  }
  const looks = ledger.looks ?? []
  lines = enteredInPlace(looks, lines)
  lines.push(...gapsBetween(looks, lines))

  lines.sort((a, b) => a.ts - b.ts || ORDER[a.kind] - ORDER[b.kind])
  if (ledger.cash === null) return { lines, unexplained: null }
  let balance = ledger.cash
  for (const line of [...lines].reverse()) {
    line.balance = balance
    balance -= line.cash
  }
  return { lines, unexplained: balance }
}
