import type { VenueQuote } from "@ktrader/feeds/exchanges/exchange"
import type { WatchOptions } from "@ktrader/feeds/exchanges/watch"
import { describe, expect, it } from "vitest"

import { watchSpot } from "./spot"

const NOW = 1_000_000
const quote = (venue: string, over: Partial<VenueQuote> = {}): VenueQuote => ({
  ...{ venue, ts: NOW - 20, seenTs: NOW, bid: 2_999, ask: 3_001, last: null },
  ...over,
})

function watched(...sent: VenueQuote[]) {
  const heard: VenueQuote[] = []
  const spot = watchSpot((options: WatchOptions) => {
    sent.forEach((one) => options.onQuote(one))
    return { health: () => [], stop: () => undefined }
  })
  spot.watchExchanges({ onQuote: (one) => heard.push(one) })
  return { spot, heard }
}

describe("the spot price that is saved with a prediction", () => {
  it("is the middle on Kraken, and the hub hears every quote as before", () => {
    const sent = [quote("bitstamp", { bid: 1, ask: 2 }), quote("kraken")]
    const { spot, heard } = watched(...sent)
    expect(spot.read(NOW)).toEqual({ price: 3_000, venue: "kraken", ts: NOW })
    expect(heard).toEqual(sent)
  })

  it("is Bitstamp's when Kraken's is old or has one side", () => {
    for (const bad of [{ seenTs: NOW - 10_001 }, { bid: 0 }])
      expect(
        watched(quote("kraken", bad), quote("bitstamp")).spot.read(NOW)?.venue
      ).toBe("bitstamp")
  })

  it("is missing without a fresh quote, and never zero", () => {
    expect(watched().spot.read(NOW)).toBeNull()
    expect(watched(quote("kraken")).spot.read(NOW + 10_001)).toBeNull()
  })
})
