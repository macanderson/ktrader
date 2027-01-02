/** Made-up contracts, books and a scanner that writes down what it says. For tests. */
import type { BookLevel, FeeSchedule } from "../market"
import { Line, type LineRules, type ScanContract } from "./line"
import { above, between, outcome, type Range } from "./payout"
import type { Gap, Ignored, Try } from "./record"
import { GapScanner } from "./scanner"

export const FEES: FeeSchedule = { kind: "quadratic", multiplier: 1 }
export const NO_FEES: FeeSchedule = { kind: "quadratic", multiplier: 0 }
export const START = Date.UTC(2027, 0, 4, 12)
const HOUR = 3_600_000

export const RULES: LineRules = {
  id: "made-up number",
  family: "made-up",
  version: 1,
  noData: "all_no",
  step: { size: 0.01, isInRules: true },
  within: null,
  inside: { certainty: "sure", why: null },
  across: { certainty: "sure", why: null },
}

export const contract = (
  ticker: string,
  range: Range,
  more: Partial<ScanContract> = {}
): ScanContract => ({
  ticker,
  event: ticker.split("-").slice(0, 2).join("-"),
  series: ticker.split("-")[0] ?? "",
  range,
  fees: FEES,
  closeTs: START + HOUR,
  payTs: START + 2 * HOUR,
  ...more,
})

export const ladder = (
  levels: readonly number[],
  more: Partial<ScanContract> = {}
): ScanContract[] =>
  levels.map((level) => contract(`UP-1-${String(level)}`, above(level), more))

/** One event with a place for each name. */
export const places = (names: readonly string[]): ScanContract[] =>
  names.map((name, at) => contract(`WIN-1-${name}`, outcome(at)))

/** Outcomes are counted, so there is none between two of them. */
export const COUNTED = { size: 1, isInRules: true } as const

export const room = (count: number): Range => between(0, count - 1)

export const lineOf = (
  contracts: readonly ScanContract[],
  rules: Partial<LineRules> = {}
): Line => new Line({ ...RULES, ...rules }, contracts)

/** [price in cents, contracts] for each level. */
export type Cents = readonly (readonly [number, number])[]

export const levels = (side: Cents): [number, number][] =>
  side.map(([cents, contracts]) => [
    Math.round(cents * 100),
    Math.round(contracts * 100),
  ])

export const offers = (side: Cents): BookLevel[] =>
  levels(side).map(([price, qty]) => ({ price, qty }))

/** A scanner on one line whose clock the test moves. Books are in cents on the YES scale. */
export class Bench {
  now = START
  readonly opened: Gap[] = []
  readonly closed: Gap[] = []
  readonly tries: Try[] = []
  readonly paid: Try[] = []
  readonly ignored: Ignored[] = []
  readonly doubted: string[][] = []
  readonly scanner: GapScanner

  constructor(line: Line) {
    this.scanner = new GapScanner("t", {
      onOpen: (gap) => this.opened.push({ ...gap }),
      onClose: (gap) => this.closed.push({ ...gap }),
      onTry: (one) => this.tries.push(one),
      onPaid: (one) => this.paid.push(one),
      onIgnored: (what) => this.ignored.push(what),
      onDoubt: (tickers) => this.doubted.push(tickers),
    })
    this.scanner.setLines([line], this.now)
    this.scanner.proven(this.now)
  }

  book(ticker: string, bids: Cents, asks: Cents): void {
    this.scanner.snapshot(ticker, levels(bids), levels(asks), this.now)
  }

  change(
    ticker: string,
    side: "bid" | "ask",
    cents: number,
    contracts: number
  ): boolean {
    this.scanner.proven(this.now)
    return this.scanner.change(
      ticker,
      side,
      Math.round(cents * 100),
      Math.round(contracts * 100),
      this.now,
      this.now
    )
  }

  /** Lets time pass, with Kalshi heard all along unless told otherwise. */
  pass(ms: number, isHeard = true): void {
    for (let left = ms; left > 0; left -= 50) {
      this.now += Math.min(50, left)
      if (isHeard) this.scanner.proven(this.now)
      this.scanner.tick(this.now)
    }
  }
}
