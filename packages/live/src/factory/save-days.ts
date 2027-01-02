/**
 * Saves past markets from a file, so that `backtestHistory` reads them like the days that the app saves
 * itself. For days that came from elsewhere: the judge has no reader of its own.
 *
 * One JSON object a line. Prices are whole numbers of 1/10,000 dollar, 0 where there was none:
 *
 *   {"ticker","kind","openTs","closeTs","floorStrike","capStrike","result","stepMs","bid":[],"ask":[],"low":[],"high":[],"index":[]}
 *
 * With `minutes` (`{"ts","close","moved"}`, `MinuteClose`) ktrader's own odds are worked out as they were
 * then. Without them they are 0: unknown. With `spot` too (`{"ts","close"}`, one exchange's minutes with
 * trades, for where the index has a hole) also by the numbers that are learned again each night, so the
 * minutes have to reach `DAYS_BEHIND_A_NIGHT` days back from the first market.
 */
import { createReadStream } from "node:fs"
import { createInterface } from "node:readline"

import type { MarketBars } from "@ktrader/core/backtest"
import { seriesOf } from "@ktrader/core/factory/program"
import { sealProblem } from "@ktrader/core/factory/sealed"
import type { Seal } from "@ktrader/core/factory/sealed"
import {
  DAYS_BEHIND_A_NIGHT,
  learnNights,
  minuteMoves,
} from "@ktrader/core/pricing/nightly"
import type { ModelNight } from "@ktrader/core/pricing/nightly"
import { pastForecasts } from "@ktrader/core/pricing/past-forecasts"
import type { MinuteClose } from "@ktrader/core/pricing/volatility"
import { coinOf, modelOf } from "@ktrader/core/pricing/volatility-coins"
import type { DocumentStore } from "@ktrader/db"
import { publishDataset, saveShard } from "@ktrader/db/documents"

const MINUTE = 60_000
const DAY = 86_400_000

type Column = "bid" | "ask" | "low" | "high" | "index"
type SavedMarket = Pick<
  MarketBars,
  | "ticker"
  | "kind"
  | "openTs"
  | "closeTs"
  | "floorStrike"
  | "capStrike"
  | "result"
  | "stepMs"
> &
  Record<Column, number[]>

async function* rowsOf<T>(path: string): AsyncGenerator<T> {
  for await (const line of createInterface({ input: createReadStream(path) }))
    if (line) yield JSON.parse(line) as T
}

function nightsFor(
  first: MarketBars | SavedMarket,
  markets: readonly MarketBars[],
  minutes: readonly MinuteClose[],
  spot: readonly MinuteClose[]
): ModelNight[] {
  const model = modelOf(coinOf(first))
  if (model === null)
    throw new Error("The price model does not know this coin.")
  const midnight = (ts: number): number => Math.floor(ts / DAY) * DAY
  const from = midnight(first.openTs)
  const until = midnight(Math.max(...markets.map(({ closeTs }) => closeTs)))
  const since = from - DAYS_BEHIND_A_NIGHT * DAY + MINUTE
  const nights = learnNights(
    model,
    minuteMoves(minutes, spot, since, until),
    from,
    until
  )
  if (nights[0]?.ts !== from)
    throw new Error(
      "The minutes do not reach back far enough for the first night."
    )
  return nights
}

export async function saveDays(
  store: DocumentStore,
  {
    id,
    markets: file,
    minutes: minutesFile,
    spot: spotFile,
    source,
    seals,
    hasRun,
  }: {
    id: string
    markets: string
    minutes?: string
    spot?: string
    source: string
    seals: readonly Seal[]
    hasRun: readonly string[]
  }
): Promise<number> {
  const saved: SavedMarket[] = []
  for await (const row of rowsOf<SavedMarket>(file)) saved.push(row)
  saved.sort((a, b) => a.openTs - b.openTs || (a.ticker < b.ticker ? -1 : 1))
  const [first] = saved
  if (!first) throw new Error("There are no markets in this file.")
  const problem = sealProblem(saved, seals, new Set(hasRun))
  if (problem !== null) throw new Error(problem)
  if (
    saved.some(
      (one) =>
        seriesOf(one.ticker) !== seriesOf(first.ticker) ||
        one.stepMs !== first.stepMs ||
        one.kind !== first.kind
    )
  )
    throw new Error("A dataset holds markets of one series.")

  const plain = saved.map((one): MarketBars => {
    const bars = Math.ceil((one.closeTs - one.openTs) / one.stepMs)
    for (const column of ["bid", "ask", "low", "high", "index"] as const)
      if (one[column].length !== bars)
        throw new Error(`${one.ticker} has not ${bars.toString()} bars.`)
    return {
      ...one,
      bid: Uint16Array.from(one.bid),
      ask: Uint16Array.from(one.ask),
      low: Uint16Array.from(one.low),
      high: Uint16Array.from(one.high),
      index: Float64Array.from(one.index),
      odds: new Uint16Array(bars),
      bigNet: new Float32Array(bars),
      history: new Float64Array(0),
      expectedMove: null,
      lastWindowSd: null,
    }
  })
  let markets = plain
  if (minutesFile !== undefined) {
    const minutes: MinuteClose[] = []
    for await (const one of rowsOf<MinuteClose>(minutesFile)) minutes.push(one)
    const forecasts = pastForecasts(plain, minutes)
    markets = plain.map((one, n) => ({ ...one, ...forecasts[n] }))
    if (spotFile !== undefined) {
      const spot: MinuteClose[] = []
      for await (const one of rowsOf<MinuteClose>(spotFile)) spot.push(one)
      const nights = nightsFor(first, markets, minutes, spot)
      const nightly = pastForecasts(plain, minutes, nights)
      markets = markets.map((one, n) => ({ ...one, nightly: nightly[n] }))
    }
  }
  const days = new Map<number, MarketBars[]>()
  for (const one of markets) {
    const day = Math.floor(one.openTs / DAY)
    days.set(day, [...(days.get(day) ?? []), one])
  }
  const shards = []
  for (const some of days.values())
    shards.push(await saveShard(store, id, some))
  await publishDataset(
    store,
    {
      id,
      title: id,
      kind: first.kind,
      stepMs: first.stepMs,
      // Nothing is held back by the dataset: seals and the ledger decide what is read.
      lockedFrom: Math.max(...markets.map(({ closeTs }) => closeTs)) + DAY,
      source,
    },
    shards
  )
  return markets.length
}
