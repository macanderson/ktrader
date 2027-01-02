/**
 * How old the live price of an underlying is on this machine, and how long an answer takes:
 *
 *   pnpm --filter @ktrader/live rate EURUSD,USDJPY 10 5
 *
 * asks for both every 10 seconds, for 5 minutes. It prints no price: some of these windows
 * belong to a test that nobody may look into yet. Nothing is printed while a market is closed.
 */
import { KalshiRest } from "@ktrader/kalshi/rest"
import { UNDERLYING_CHARTS } from "@ktrader/kalshi/underlying-charts"

import { systemClock } from "./clock"
import { startUnderlyingRates } from "./underlying-rate"

const [ids = "", every = "60", minutes = "5"] = process.argv.slice(2)
const rows = ids.split(",").map((id) => {
  const row = UNDERLYING_CHARTS.find((one) => one.id === id)
  if (row?.seconds) return row
  const known = UNDERLYING_CHARTS.filter(({ seconds }) => seconds)
  throw new Error(
    `Kalshi draws no seconds of "${id}". It does of ${known.map((one) => one.id).join(", ")}.`
  )
})
const rates = startUnderlyingRates({
  rest: new KalshiRest(),
  clock: systemClock,
  rows,
  everyMs: Number(every) * 1_000,
  onRead: (id, { askedTs, answeredTs, newestTs, problem }) => {
    const now = new Date().toISOString()
    process.stdout.write(
      problem === null && askedTs && answeredTs && newestTs
        ? `${now} ${id} in hand ${answeredTs - newestTs} ms old, the answer took ${answeredTs - askedTs} ms\n`
        : `${now} ${id} no value: ${String(problem)}\n`
    )
  },
})
setTimeout(() => rates.stop(), Number(minutes) * 60_000)
