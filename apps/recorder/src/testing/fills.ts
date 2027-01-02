/** Made-up books, trades and orders for the tests of `../fills.ts`. Prices are in hundredths of a cent, and quantities in hundredths of a contract. */
import { checkFills } from "../fills"
import type { FilledOrder } from "../fills"
import type { Line } from "../format"

export const A = "KXETH15M-A"
export const B = "KXETH15M-B"
/** What Kalshi stamped at `ts` arrives 20 ms later. */
const kalshi = (ts: number) => ({
  ...{ ts, seenTs: ts + 20, sentTs: ts + 1, seq: 1 },
})

export type Level = [price: string, qty: string]
export const book = (
  ts: number,
  yes: Level[],
  no: Level[],
  ticker = A
): Line => ({
  t: "snapshot",
  ...kalshi(ts),
  msg: { market_ticker: ticker, yes_dollars_fp: yes, no_dollars_fp: no },
  src: "kalshi",
})
export const change = (
  ts: number,
  side: "yes" | "no",
  price: string,
  by: string,
  ticker = A
): Line => ({
  t: "delta",
  ...kalshi(ts),
  msg: { market_ticker: ticker, side, price_dollars: price, delta_fp: by },
})
let trades = 0
/** Somebody takes: whoever buys NO trades with the bids. */
export const trade = (
  ts: number,
  taker: "yes" | "no",
  price: string,
  qty: string,
  id = `t${++trades}`,
  ticker = A
): Line => ({
  t: "trade",
  ...kalshi(ts),
  msg: {
    ...{ trade_id: id, market_ticker: ticker, ts_ms: ts, count_fp: qty },
    ...{ yes_price_dollars: price, taker_outcome_side: taker },
  },
})
export const gap = (
  seenTs: number,
  fromTs: number | null,
  scope?: string
): Line => ({
  ...{ t: "gap", ts: null, seenTs, id: `g${seenTs}` },
  ...{ cause: "lost connection", fromTs },
  ...(scope !== undefined && { scope }),
})

export const order = (given: Partial<FilledOrder>): FilledOrder => ({
  ...{ clientId: "one", ticker: A, closeTs: 900_000, book: "bid" },
  ...{ limit: 6_200, isSale: false, arrivedTs: 10_000, fills: [] },
  ...given,
})
export const took = (price: number, qty: number, ts = 10_000) => ({
  ...{ price, qty, maker: false, ts },
})
export const waitedFor = (price: number, qty: number, ts: number) => ({
  ...{ price, qty, maker: true, ts },
})

export function check(lines: Line[], orders: FilledOrder[], isPaper = true) {
  const one = checkFills(orders, isPaper)
  for (const line of lines) one.apply(line)
  return one.end()
}
