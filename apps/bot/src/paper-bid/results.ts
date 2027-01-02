/**
 * The results of the contracts that have a bid or a stranger's bid in the file of a close, and
 * what the fills made by them: the strict count of the trades, the offered fills, and both.
 */
import { endingOf, newYorkDay, paidFor, tradeFee } from "@ktrader/core"
import type { MarketSpec } from "@ktrader/core"
import { formatEvent } from "@ktrader/kalshi/tickers"

import { FORM } from "./records"
import type { BidLine } from "./records"

export interface Count {
  qty: number
  /** Made after the fee of a waiting order, in millionths of a dollar. */
  micros: number
}

export type Tally = Record<
  "through" | "at_price" | "offered" | "strict" | "withOffers",
  Count
>

/** Fills of contracts without a result yet are left out. */
export function tally(lines: readonly BidLine[]): Tally {
  const none = (): Count => ({ qty: 0, micros: 0 })
  const sum: Tally = {
    through: none(),
    at_price: none(),
    offered: none(),
    strict: none(),
    withOffers: none(),
  }
  const results = new Map(
    lines.flatMap((x) => (x.type === "result" ? [[x.ticker, x] as const] : []))
  )
  for (const line of lines) {
    if (line.type !== "fill") continue
    const result = results.get(line.ticker)
    if (!result) continue
    const made = (to: Count, qty: number): void => {
      if (qty <= 0) return
      const gain = paidFor(line.side, result.ending) - line.price
      to.qty += qty
      to.micros += gain * qty - tradeFee(line.price, qty, result.fees, "maker")
    }
    made(sum[line.by], line.qty)
    if (line.by === "offered") made(sum.withOffers, line.qty)
    else {
      made(sum.strict, line.qty)
      made(sum.withOffers, line.withOffered ?? line.qty)
    }
  }
  return sum
}

const inWords = (sum: Tally): string =>
  Object.entries(sum)
    .map(
      ([kind, { qty, micros }]) =>
        `${kind} ${qty / 100} contracts ${(micros / 10_000).toFixed(1)} cents`
    )
    .join(", ")

interface Options {
  series: readonly string[]
  levelsOf: (eventTicker: string) => Promise<MarketSpec[]>
  store: {
    read(closeTs: number): BidLine[]
    write(closeTs: number, line: BidLine): void
  }
  now: () => number
  say: (message: string) => void
}

export class Results {
  /** The tickers of each close that still have no result. */
  private readonly owed = new Map<number, Set<string>>()

  constructor(private readonly options: Options) {}

  /** Takes note of what the lines of a close will need a result for. */
  owe(closeTs: number, lines: readonly BidLine[]): void {
    const known = new Set(
      lines.flatMap((x) => (x.type === "result" ? [x.ticker] : []))
    )
    for (const line of lines) {
      if (line.type !== "placed" && line.type !== "stranger") continue
      if (known.has(line.ticker)) continue
      const tickers = this.owed.get(closeTs) ?? new Set()
      this.owed.set(closeTs, tickers.add(line.ticker))
    }
  }

  /** Writes down the results that Kalshi has by now. */
  async read(): Promise<void> {
    const { series, levelsOf, store, now, say } = this.options
    for (const [closeTs, tickers] of this.owed) {
      if (now() <= closeTs) continue
      for (const one of series) {
        if (![...tickers].some((x) => x.startsWith(`${one}-`))) continue
        try {
          for (const spec of await levelsOf(formatEvent(one, closeTs))) {
            const ending = endingOf(spec)
            if (ending === null || !tickers.delete(spec.ticker)) continue
            const { ticker, fees } = spec
            store.write(closeTs, {
              ...{ type: "result", ticker, ts: now(), ending, fees },
              form: FORM,
            })
          }
        } catch (error) {
          const why = error instanceof Error ? error.message : String(error)
          say(`The results of ${one} could not be read. ${why}`)
        }
      }
      if (tickers.size > 0 || !this.owed.delete(closeTs)) continue
      const sum = inWords(tally(store.read(closeTs)))
      say(`Results of ${newYorkDay(closeTs)}, after fees: ${sum}.`)
    }
  }
}
