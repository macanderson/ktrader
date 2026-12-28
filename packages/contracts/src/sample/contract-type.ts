/** Kalshi's 15-minute Bitcoin contract with the sample's own simple odds. */
import type { MarketSpec } from "@ktrader/core"
import type {
  ContractType,
  Following,
} from "@ktrader/core/platform/contract-type"
import { parseMarket, windowsAround } from "@ktrader/kalshi/tickers"

import { createSampleModel } from "./model"
import { SAMPLE_ID, SAMPLE_MODEL } from "./names"

const SERIES = "KXBTC15M"
const MINUTE = 60_000
/** The next contract joins this long before it opens. */
const LEAD = MINUTE
/** A closed one stays this long, so that its result is seen. */
const TAIL = 3 * MINUTE

export const sampleType: ContractType = {
  id: SAMPLE_ID,
  name: "Sample: Bitcoin, 15 minutes",
  venue: "kalshi",
  series: [SERIES],
  sources: ["kalshi", "cf-benchmarks"],
  modelVersion: SAMPLE_MODEL,
  readTicker(ticker) {
    const name = parseMarket(ticker)
    return name?.series === SERIES
      ? {
          ticker,
          eventTicker: name.eventTicker,
          closeTs: name.closeTs,
          kind: "updown",
        }
      : null
  },
  events: (now) =>
    windowsAround(now, LEAD, TAIL).map(({ eventTicker, openTs, closeTs }) => ({
      series: SERIES,
      eventTicker,
      openTs,
      closeTs,
    })),
  follow,
  createModel: createSampleModel,
}

function follow(
  listed: Iterable<MarketSpec>,
  _price: number | null,
  now: number,
  before: Following
): Following {
  const markets = [...listed]
    .filter(
      ({ seriesTicker, openTs, closeTs }) =>
        seriesTicker === SERIES && openTs - LEAD <= now && now < closeTs + TAIL
    )
    .sort((a, b) => a.closeTs - b.closeTs)
  const results = new Map<string, number>()
  for (const { ticker, result } of markets)
    if (result !== null) results.set(ticker, before.results.get(ticker) ?? now)
  return { markets, centers: new Map(), results }
}
