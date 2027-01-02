/** Events written by hand and what the variables say of them, for the tests that count a number themselves. */
import type { MarketEvent } from "./events"
import type { DayTally } from "./past"
import type { Registry } from "./registry"
import { createSeconds } from "./seconds"
import { inOrder, neverCloses, NOON, TICKER } from "./testing"

/** What the variables say at `NOON` plus `at` seconds, by column. Of what arrives later they do not hear. */
export function valuesOf(
  registry: Registry,
  some: readonly MarketEvent[],
  at: number,
  tallies: readonly DayTally[] = []
) {
  const seconds = createSeconds({
    registry,
    tallies: (asset) => tallies.filter((one) => one.asset === asset),
    closeOf: neverCloses,
  })
  for (const event of inOrder(some))
    if (event.seenTs <= ms(at)) seconds.hear(event)
  seconds.advance(NOON + at * 1_000 + 1)
  const row = (of: string, kind: "market" | "index") =>
    seconds.columns[kind].map((column, i) => [
      column.replace(/_v1$/, ""),
      seconds.latest(of)?.raw[i] ?? null,
    ])
  return Object.fromEntries([
    ...row(TICKER, "market"),
    ...row("TESTI", "index"),
  ]) as Record<string, number | null>
}

/** Seconds after noon. Everything arrives a tenth of a second after it happened. */
export const ms = (seconds: number): number =>
  NOON + Math.round(seconds * 1_000)
export const seen = (seconds: number) => ({ seenTs: ms(seconds) + 100 })
export const whole = (at: number, bid = 1_000, ask = 2_000): MarketEvent => ({
  type: "book",
  ticker: TICKER,
  ts: ms(at),
  bids: [
    [4_500, bid],
    [4_400, 900],
  ],
  asks: [
    [4_700, ask],
    [4_800, 700],
  ],
  ...seen(at),
})
export const change = (
  at: number,
  side: "bid" | "ask",
  price: number,
  delta: number
): MarketEvent => ({
  type: "change",
  ticker: TICKER,
  ts: ms(at),
  side,
  price,
  delta,
  ...seen(at),
})
let trades = 0
export const trade = (
  at: number,
  taker: "yes" | "no",
  price: number,
  qty: number
): MarketEvent => ({
  type: "print",
  print: {
    id: `t${String(++trades).padStart(5, "0")}`,
    ticker: TICKER,
    ts: ms(at),
    price,
    qty,
    taker,
    block: false,
  },
  ...seen(at),
})
export const complete: MarketEvent = {
  type: "complete",
  tickers: null,
  seenTs: NOON,
}
