import { endingProblem, UNKNOWN_SHARD } from "@ktrader/core"
import { coinOf } from "@ktrader/core/pricing/volatility-coins"
import { STANDARD_FEES } from "@ktrader/core/risk/account"
import { FINE_TAILS } from "@ktrader/core/ticks"
import { describe, expect, it } from "vitest"

import {
  bookFrom,
  candleFrom,
  eventFeesFrom,
  indexTickFrom,
  marketChangeFrom,
  printFrom,
  quoteFromMarket,
  quoteFromTicker,
  seriesFrom,
  specFrom,
  statusAt,
} from "./normalize"
import { WireError } from "./wire"

const fees = { kind: "quadratic", multiplier: 1 } as const

/** Shaped like Kalshi's own markets, with invented numbers. */
const window = {
  ticker: "KXBTC15M-27JAN051530-30",
  event_ticker: "KXBTC15M-27JAN051530",
  exchange_index: 2,
  title: "BTC price up in next 15 mins?",
  yes_sub_title: "Target Price: $61,234.50",
  open_time: "2027-01-05T20:15:00Z",
  close_time: "2027-01-05T20:30:00Z",
  status: "active",
  strike_type: "greater_or_equal",
  floor_strike: 61_234.5,
  price_ranges: [
    { start: "0.0000", end: "0.1000", step: "0.0010" },
    { start: "0.1000", end: "0.9000", step: "0.0100" },
    { start: "0.9000", end: "1.0000", step: "0.0010" },
  ],
  result: "",
  expiration_value: "",
  yes_bid_dollars: "0.4300",
  yes_bid_size_fp: "120.50",
  yes_ask_dollars: "0.4500",
  yes_ask_size_fp: "80.00",
  last_price_dollars: "0.4400",
}

const bucket = {
  ...window,
  ticker: "KXBTC-27JAN0515-B61150",
  event_ticker: "KXBTC-27JAN0515",
  title: "Bitcoin price range on Jan 5, 2027?",
  yes_sub_title: "$61,100 to 61,199.99",
  strike_type: "between",
  floor_strike: 61_100,
  cap_strike: 61_199.99,
  price_ranges: [{ start: "0.0000", end: "1.0000", step: "0.0100" }],
}

describe("specFrom", () => {
  it("reads a 15-minute contract", () => {
    expect(specFrom(window, { fees })).toEqual({
      ticker: "KXBTC15M-27JAN051530-30",
      eventTicker: "KXBTC15M-27JAN051530",
      seriesTicker: "KXBTC15M",
      kind: "updown",
      title: "BTC price up in next 15 mins?",
      label: "Up",
      openTs: Date.parse("2027-01-05T20:15:00Z"),
      closeTs: Date.parse("2027-01-05T20:30:00Z"),
      floorStrike: 61_234.5,
      capStrike: null,
      floorInclusive: true,
      bands: [
        { from: 10, to: 1_000, step: 10 },
        { from: 1_000, to: 9_000, step: 100 },
        { from: 9_000, to: 9_990, step: 10 },
      ],
      fees,
      shard: 2,
      status: "open",
      result: null,
      settledAt: null,
    })
  })

  it("does not guess where a market is that names no exchange", () => {
    const { exchange_index: _exchange, ...unsaid } = window
    expect(specFrom(unsaid, { fees }).shard).toBe(UNKNOWN_SHARD)
  })

  it("knows the strike only once there is one", () => {
    const { strike_type: _type, floor_strike: _floor, ...before } = window
    const unopened = {
      ...before,
      status: "initialized",
      yes_sub_title: "Target price: TBD",
    }
    expect(specFrom(unopened, { fees })).toMatchObject({
      floorStrike: null,
      floorInclusive: true,
      status: "unopened",
    })
    // The first contracts of this series said it only in words.
    const words = { ...before, yes_sub_title: "Price to beat: $1,089,995.56" }
    expect(specFrom(words, { fees }).floorStrike).toBe(1_089_995.56)
  })

  it.each([
    ["10,000 times too small", 6.12345],
    ["10,000 times too large", 612_345_000],
    ["a dollar off", 61_235.5],
  ])("takes the strike in words when the number is %s", (_, floor_strike) => {
    const market = { ...window, floor_strike }
    expect(specFrom(market, { fees }).floorStrike).toBe(61_234.5)
  })

  it.each([
    ["has more digits than the words", 61_234.504, "Target Price: $61,234.50"],
    ["is a cent above the words", 61_234.5, "Target Price: $61,234.49"],
    ["is a cent below the words", 61_234.5, "Target Price: $61,234.51"],
  ])("keeps the number when it %s", (_, floor_strike, yes_sub_title) => {
    const market = { ...window, floor_strike, yes_sub_title }
    expect(specFrom(market, { fees }).floorStrike).toBe(floor_strike)
  })

  it.each([
    ["say there is none yet", "Target price: TBD"],
    ["name no dollars", "Target Price: 61,300.00"],
    ["name no amount", "Target Price: $"],
    ["say zero", "Target Price: $0.00"],
    ["name two amounts", "$61,300.00 or $61,400.00"],
    ["are missing", undefined],
    ["are null", null],
    ["are empty", ""],
  ])("keeps the number when the words %s", (_, yes_sub_title) => {
    const market = { ...window, yes_sub_title }
    expect(specFrom(market, { fees }).floorStrike).toBe(61_234.5)
  })

  it.each([
    ["say there is none yet", "Target price: TBD"],
    ["say zero", "Target Price: $0.00"],
    ["name two amounts", "$61,300.00 or $61,400.00"],
  ])("knows no strike without a number when the words %s", (_, words) => {
    const market = { ...window, floor_strike: undefined, yes_sub_title: words }
    expect(specFrom(market, { fees }).floorStrike).toBeNull()
  })

  /** Shaped like Kalshi's XRP markets, with invented numbers. */
  const cheap = {
    ...window,
    ticker: "KXXRP15M-27JAN051530-30",
    event_ticker: "KXXRP15M-27JAN051530",
    title: "XRP price up in next 15 mins?",
    yes_sub_title: "Target Price: $0.7514",
    floor_strike: 0.7514,
  }

  it("reads the up-or-down contract of another coin, with its coin and the decimals its result has", () => {
    expect(specFrom(cheap, { fees })).toMatchObject({
      seriesTicker: "KXXRP15M",
      kind: "updown",
      label: "Up",
      floorStrike: 0.7514,
      coin: "XRP",
      decimals: 4,
    })
    const solana = {
      ...window,
      ticker: "KXSOL15M-27JAN051530-30",
      event_ticker: "KXSOL15M-27JAN051530",
      yes_sub_title: "Target Price: $59.5608",
      floor_strike: 59.5608,
    }
    expect(specFrom(solana, { fees })).toMatchObject({
      kind: "updown",
      floorStrike: 59.5608,
      coin: "SOL",
      decimals: 4,
    })
    // Ether settles in whole cents like Bitcoin, which is what a market that does not say means.
    const ether = {
      ...window,
      ticker: "KXETH15M-27JAN051530-30",
      event_ticker: "KXETH15M-27JAN051530",
    }
    expect(specFrom(ether, { fees })).toMatchObject({
      kind: "updown",
      coin: "ETH",
    })
    expect(specFrom(ether, { fees })).not.toHaveProperty("decimals")
    // A market that names no coin is Bitcoin's: its specs stay as they were stored.
    expect(specFrom(window, { fees })).not.toHaveProperty("decimals")
    expect(specFrom(window, { fees })).not.toHaveProperty("coin")
    expect(specFrom(bucket, { fees })).not.toHaveProperty("coin")
  })

  it.each([
    ["ten times too small", 0.07514],
    ["two cents off", 0.7714],
    ["10,000 times too large", 7_514],
  ])("takes a cheap coin's strike in words when the number is %s", (_, n) => {
    const market = { ...cheap, floor_strike: n }
    expect(specFrom(market, { fees }).floorStrike).toBe(0.7514)
  })

  it.each([
    ["is one step above the words", 0.7515, "Target Price: $0.7514"],
    ["is one step below the words", 0.7513, "Target Price: $0.7514"],
    ["has fewer digits than the words", 0.751, "Target Price: $0.7510"],
    // Solana's words had four decimals and were a whole cent low in January 2026.
    ["is a cent above low words", 0.7614, "Price to beat: $0.7514"],
    // XRP's words had five decimals then, and were one step of the fifth low.
    ["is a step above finer words", 0.7514, "Price to beat: $0.75139"],
  ])("keeps a cheap coin's number when it %s", (_, n, yes_sub_title) => {
    const market = { ...cheap, floor_strike: n, yes_sub_title }
    expect(specFrom(market, { fees }).floorStrike).toBe(n)
  })

  it("takes the words of a coin under three cents when the number has its digits moved", () => {
    const tiny = {
      ...cheap,
      floor_strike: 0.001234,
      yes_sub_title: "Target Price: $0.01234",
    }
    expect(specFrom(tiny, { fees }).floorStrike).toBe(0.01234)
  })

  /**
   * Shaped like Kalshi's Dogecoin markets, with invented numbers: the number
   * is cut to six decimals, and the strike in full has all seven.
   */
  const dogecoin = {
    ...window,
    ticker: "KXDOGE15M-27JAN051530-30",
    event_ticker: "KXDOGE15M-27JAN051530",
    title: "Dogecoin price up in next 15 mins?",
    yes_sub_title: "Target Price: $0.0612349",
    floor_strike: 0.061234,
    custom_strike: {
      floor_strike: "0.0612349",
      round_digits: "7",
      strike_type: "greater_or_equal",
    },
  }

  it("takes the strike that a market gives in full, and the decimals it names", () => {
    expect(specFrom(dogecoin, { fees })).toMatchObject({
      floorStrike: 0.0612349,
      floorInclusive: true,
      decimals: 7,
    })
    // The full strike stands against the words too.
    const low = { ...dogecoin, yes_sub_title: "Target Price: $0.0612348" }
    expect(specFrom(low, { fees }).floorStrike).toBe(0.0612349)
    // The decimals a market names stand against those of its coin.
    const finer = { ...cheap, custom_strike: { round_digits: "5" } }
    expect(specFrom(finer, { fees })).toMatchObject({
      floorStrike: 0.7514,
      decimals: 5,
    })
    // Two decimals are what a market without the field means, so Bitcoin's specs stay as they were stored.
    const cents = { ...window, custom_strike: { round_digits: "2" } }
    expect(specFrom(cents, { fees })).not.toHaveProperty("decimals")
    expect(specFrom(cents, { fees }).floorStrike).toBe(61_234.5)
  })

  it("gives Dogecoin the price steps and the fee that a test on the past takes", () => {
    const series = seriesFrom({
      ticker: "KXDOGE15M",
      fee_type: "quadratic",
      fee_multiplier: 1,
    })
    const spec = specFrom(dogecoin, series)
    expect(spec).toMatchObject({ kind: "updown", coin: "DOGE" })
    expect(spec.bands).toEqual(FINE_TAILS)
    expect(spec.fees).toEqual(STANDARD_FEES)
  })

  it("takes the words where a result has more decimals than the number holds", () => {
    // An older market: seven decimals, and the strike not given in full.
    const cut = {
      ...cheap,
      yes_sub_title: "Target Price: $0.0612349",
      floor_strike: 0.061234,
      custom_strike: { round_digits: "7" },
    }
    expect(specFrom(cut, { fees }).floorStrike).toBe(0.0612349)
    // One step of the seventh decimal is enough: 0.0612340 is not 0.0612341.
    const near = {
      ...cut,
      yes_sub_title: "Target Price: $0.0612341",
      floor_strike: 0.061234,
    }
    expect(specFrom(near, { fees }).floorStrike).toBe(0.0612341)
  })

  it.each([
    ["is no object", "0.0612349"],
    ["is a list", ["0.0612349"]],
    ["has a strike that is no amount", { floor_strike: "TBD" }],
    ["has a strike of zero", { floor_strike: "0" }],
    ["names decimals that are no count", { round_digits: "many" }],
    ["names more decimals than any coin has", { round_digits: "40" }],
  ])(
    "goes by the number and the words when what a market gives in full %s",
    (_, custom_strike) => {
      const market = { ...cheap, custom_strike }
      expect(specFrom(market, { fees })).toMatchObject({
        floorStrike: 0.7514,
        decimals: 4,
      })
    }
  )

  it("reads the strike of a ladder that gives it only in full", () => {
    // Shaped like Kalshi's hourly Dogecoin ladder, with invented numbers.
    const rung = {
      ...bucket,
      ticker: "KXDOGED-27JAN0516-T0.0563999",
      event_ticker: "KXDOGED-27JAN0516",
      yes_sub_title: "$0.0564 or above",
      strike_type: "custom",
      floor_strike: undefined,
      cap_strike: undefined,
      custom_strike: {
        floor_strike: "0.0563999",
        round_digits: "7",
        strike_type: "greater",
      },
    }
    expect(specFrom(rung, { fees })).toMatchObject({
      floorStrike: 0.0563999,
      capStrike: null,
      floorInclusive: false,
      decimals: 7,
    })
    const range = {
      ...rung,
      custom_strike: {
        floor_strike: "0.056",
        cap_strike: "0.0569999",
        strike_type: "between",
      },
    }
    expect(specFrom(range, { fees })).toMatchObject({
      floorStrike: 0.056,
      capStrike: 0.0569999,
      floorInclusive: true,
    })
  })

  it("stops the lowest bucket just short of its cap when Kalshi names its rule under the full strike", () => {
    const lowest = {
      ...bucket,
      strike_type: "custom",
      floor_strike: undefined,
      cap_strike: undefined,
      custom_strike: { cap_strike: "39200", strike_type: "less" },
    }
    expect(specFrom(lowest, { fees })).toMatchObject({
      kind: "range",
      floorStrike: null,
      capStrike: 39_199.99,
    })
    // One step of the result's last decimal, whatever the coin costs.
    const fine = {
      ...lowest,
      custom_strike: { ...lowest.custom_strike, round_digits: "4" },
    }
    expect(specFrom(fine, { fees }).capStrike).toBe(39_199.9999)
    // The same rule for a strike that changes while the market runs.
    expect(
      marketChangeFrom({
        event_type: "metadata_updated",
        market_ticker: lowest.ticker,
        strike_type: "custom",
        custom_strike: { cap_strike: "39200", strike_type: "less" },
      })?.change
    ).toMatchObject({ capStrike: 39_199.99 })
  })

  it("keeps the number of a market whose words name a rung, not one strike", () => {
    const rung = {
      ...bucket,
      event_ticker: "KXBTCD-27JAN0515",
      strike_type: "greater",
      floor_strike: 61_199.99,
      cap_strike: undefined,
      yes_sub_title: "$62,000 or above",
    }
    expect(specFrom(rung, { fees }).floorStrike).toBe(61_199.99)
  })

  it.each([
    [
      "an hourly rung",
      {
        ...bucket,
        event_ticker: "KXBTCD-27JAN0515",
        strike_type: "greater",
        floor_strike: 61_199.99,
        cap_strike: undefined,
        yes_sub_title: "$61,200 or above",
      },
      {
        kind: "above",
        label: "$61,200 or above",
        floorStrike: 61_199.99,
        capStrike: null,
        floorInclusive: false,
      },
    ],
    [
      "a bucket",
      bucket,
      {
        kind: "range",
        label: "$61,100 to 61,199.99",
        floorStrike: 61_100,
        capStrike: 61_199.99,
        floorInclusive: true,
        bands: [{ from: 100, to: 9_900, step: 100 }],
      },
    ],
    [
      "the lowest bucket, which stops just short of its cap",
      {
        ...bucket,
        strike_type: "less",
        floor_strike: undefined,
        cap_strike: 39_200,
      },
      { kind: "range", floorStrike: null, capStrike: 39_199.99 },
    ],
    [
      "the highest bucket",
      {
        ...bucket,
        strike_type: "greater",
        floor_strike: 67_799.99,
        cap_strike: null,
      },
      {
        kind: "range",
        floorStrike: 67_799.99,
        capStrike: null,
        floorInclusive: false,
      },
    ],
    [
      "a market about something else, left as Kalshi has it",
      {
        ...bucket,
        event_ticker: "KXHIGHNY-27JAN05",
        strike_type: "less",
        floor_strike: undefined,
        cap_strike: 50,
        title: undefined,
      },
      {
        kind: "other",
        seriesTicker: "KXHIGHNY",
        capStrike: 50,
        title: "$61,100 to 61,199.99",
      },
    ],
  ])("reads %s", (_, market, expected) => {
    expect(specFrom(market, { fees })).toMatchObject(expected)
  })

  it.each(["KXHIGHNY-27JAN05", "KXOIL15M-27JAN051530", "KXETHD-27JAN0515"])(
    "takes %s, which no row knows, for a market of nobody's and not for one on Bitcoin",
    (event_ticker) => {
      const unknown = specFrom({ ...window, event_ticker }, { fees })
      expect(unknown).not.toHaveProperty("coin")
      expect(coinOf(unknown)).toBeNull()
      expect(coinOf(specFrom(window, { fees }))).toBe("BTC")
    }
  )

  it.each([
    ["finalized", "settled"],
    ["determined", "determined"],
    ["disputed", "determined"],
    ["amended", "determined"],
    ["closed", "closed"],
    ["inactive", "paused"],
    ["something new", "paused"],
  ])("calls %s %s", (status, expected) => {
    expect(specFrom({ ...window, status }, { fees }).status).toBe(expected)
  })

  it("keeps the result and the index value it settled on", () => {
    const done = {
      ...window,
      status: "finalized",
      result: "no",
      expiration_value: "61200.07",
    }
    expect(specFrom(done, { fees })).toMatchObject({
      result: "no",
      settledAt: 61_200.07,
    })
    const odd = { ...done, result: "scalar", expiration_value: "Rain" }
    expect(specFrom(odd, { fees })).toMatchObject({
      result: null,
      settledAt: null,
    })
  })

  it.each([
    ["a value in between", "0.4000", 4_000],
    ["a value with fewer decimals", "0.4", 4_000],
    ["a value finer than a price, rounded", "0.008150", 82],
    ["nothing", "0.0000", 0],
    ["the whole dollar", "1.0000", 10_000],
  ])(
    "reads what a contract pays for a scalar result: %s",
    (_, value, payout) => {
      const odd = {
        ...window,
        status: "finalized",
        result: "scalar",
        settlement_value_dollars: value,
        // It could be the value again. It is never taken for a price of the coin.
        expiration_value: "0.40",
      }
      const spec = specFrom(odd, { fees })
      expect(spec).toMatchObject({ result: null, payout, settledAt: null })
      expect(endingProblem(spec)).toBeNull()
    }
  )

  it.each([undefined, null, "", "-0.1", "1.0001", "40", "0.4 dollars", 0.4])(
    "says that a scalar result with the value %j cannot be used",
    (value) => {
      const odd = {
        ...window,
        status: "determined",
        result: "scalar",
        settlement_value_dollars: value,
      }
      const spec = specFrom(odd, { fees })
      expect(spec.result).toBeNull()
      expect(spec).not.toHaveProperty("payout")
      expect(endingProblem(spec)).toBe(
        `Kalshi has decided ${spec.ticker} and does not say what a contract pays, or names a value that is not between $0 and $1.`
      )
    }
  )

  it("leaves the payout out for yes, for no and before there is a result", () => {
    for (const result of ["yes", "no", "", undefined]) {
      const market = { ...window, result, settlement_value_dollars: "1.0000" }
      expect(specFrom(market, { fees })).not.toHaveProperty("payout")
    }
    expect(endingProblem(specFrom(window, { fees }))).toBeNull()
  })

  it("takes what the market does not say from its event", () => {
    const context = { fees, seriesTicker: "KXBTC", eventTitle: "Bitcoin?" }
    const spec = specFrom(
      { ...bucket, title: undefined, event_ticker: "ODD-NAME" },
      context
    )
    expect(spec).toMatchObject({ kind: "range", title: "Bitcoin?" })
  })

  it("falls back to whole cents when no price ladder is given", () => {
    const spec = specFrom({ ...bucket, price_ranges: null }, { fees })
    expect(spec.bands).toEqual([{ from: 100, to: 9_900, step: 100 }])
  })

  it("refuses a price ladder without steps", () => {
    const price_ranges = [{ start: "0.0000", end: "1.0000", step: "0.0000" }]
    expect(() => specFrom({ ...window, price_ranges }, { fees })).toThrow(
      WireError
    )
  })

  it("refuses a market it cannot place in time", () => {
    expect(() =>
      specFrom({ ...window, close_time: undefined }, { fees })
    ).toThrow(/close_time/)
  })
})

describe("statusAt", () => {
  const spec = { status: "unopened", openTs: 1_000, closeTs: 2_000 } as const
  it("opens and closes by the clock, because Kalshi does not announce it", () => {
    expect(statusAt(spec, 999)).toBe("unopened")
    expect(statusAt(spec, 1_000)).toBe("open")
    expect(statusAt(spec, 1_999)).toBe("open")
    expect(statusAt(spec, 2_000)).toBe("closed")
    expect(statusAt({ ...spec, status: "open" }, 2_000)).toBe("closed")
    expect(statusAt({ ...spec, status: "paused" }, 1_500)).toBe("paused")
    expect(statusAt({ ...spec, status: "paused" }, 2_000)).toBe("closed")
    // What comes after the close stays as it is.
    expect(statusAt({ ...spec, status: "determined" }, 1_500)).toBe(
      "determined"
    )
    expect(statusAt({ ...spec, status: "settled" }, 2_500)).toBe("settled")
  })
})

describe("fees", () => {
  const series = {
    ticker: "KXBTC15M",
    fee_type: "quadratic_with_maker_fees",
    fee_multiplier: 0.5,
  }
  it("come from the series", () => {
    expect(seriesFrom(series)).toEqual({
      ticker: "KXBTC15M",
      fees: { kind: "quadratic_with_maker_fees", multiplier: 0.5 },
    })
  })

  it("can be set for one event", () => {
    const event = { fee_type_override: "flat", fee_multiplier_override: 2 }
    expect(eventFeesFrom(event)).toEqual({ kind: "flat", multiplier: 2 })
    expect(eventFeesFrom({})).toBeNull()
    expect(
      eventFeesFrom({ fee_type_override: null, fee_multiplier_override: null })
    ).toBeNull()
  })

  it("are never guessed", () => {
    expect(() => seriesFrom({ ...series, fee_type: "cubic" })).toThrow(
      WireError
    )
    expect(() => seriesFrom({ ...series, fee_multiplier: undefined })).toThrow(
      /fee_multiplier/
    )
    expect(() => seriesFrom({ ...series, fee_multiplier: -1 })).toThrow(
      WireError
    )
  })
})

describe("quotes", () => {
  it("reads both sides and the last trade", () => {
    expect(quoteFromMarket(window, 5)).toEqual({
      ticker: "KXBTC15M-27JAN051530-30",
      ts: 5,
      bid: 4_300,
      bidQty: 12_050,
      ask: 4_500,
      askQty: 8_000,
      last: 4_400,
    })
  })

  it("does not mistake an empty side for a price of 0 or $1", () => {
    const empty = {
      market_ticker: "KXBTC-27JAN0515-B61150",
      ts_ms: 7,
      yes_bid_dollars: "0.0000",
      yes_bid_size_fp: "0.00",
      yes_ask_dollars: "1.0000",
      yes_ask_size_fp: "0.00",
      price_dollars: "0.0000",
    }
    expect(quoteFromTicker(empty)).toEqual({
      ticker: "KXBTC-27JAN0515-B61150",
      ts: 7,
      bid: null,
      bidQty: 0,
      ask: null,
      askQty: 0,
      last: null,
    })
  })

  it.each([
    ["a size of 0 at a real price", "0.4300", "0.00"],
    ["a price of 0", "0.0000", "5.00"],
    ["a price of $1", "1.0000", "5.00"],
  ])("takes %s for an empty side", (_, price, size) => {
    const quote = quoteFromTicker({
      market_ticker: "T",
      ts_ms: 7,
      yes_bid_dollars: price,
      yes_bid_size_fp: size,
      yes_ask_dollars: price,
      yes_ask_size_fp: size,
    })
    expect(quote).toMatchObject({ bid: null, bidQty: 0, ask: null, askQty: 0 })
    // Before the first trade there may be no last price at all.
    expect(quote.last).toBeNull()
  })
})

describe("bookFrom", () => {
  it("puts NO bids on the YES scale, best price first on both sides", () => {
    const book = bookFrom(
      {
        yes_dollars: [
          ["0.0100", "500.00"],
          ["0.4200", "10.00"],
          ["0.4300", "7.25"],
        ],
        no_dollars: [
          ["0.0300", "90.00"],
          ["0.5400", "0.00"],
          ["0.5500", "20.00"],
        ],
      },
      "T",
      9
    )
    expect(book).toEqual({
      ticker: "T",
      ts: 9,
      bids: [
        { price: 4_300, qty: 725 },
        { price: 4_200, qty: 1_000 },
        { price: 100, qty: 50_000 },
      ],
      asks: [
        { price: 4_500, qty: 2_000 },
        { price: 9_700, qty: 9_000 },
      ],
    })
  })

  it("reads an empty book", () => {
    expect(bookFrom({ yes_dollars: null }, "T", 1)).toEqual({
      ticker: "T",
      ts: 1,
      bids: [],
      asks: [],
    })
  })
})

describe("printFrom", () => {
  const trade = {
    trade_id: "t-1",
    count_fp: "136.00",
    yes_price_dollars: "0.3600",
    no_price_dollars: "0.6400",
    taker_side: "yes",
    taker_outcome_side: "no",
    is_block_trade: false,
  }
  const expected = {
    id: "t-1",
    ticker: "T",
    ts: 1_799_180_000_250,
    price: 3_600,
    qty: 13_600,
    taker: "no",
    block: false,
  }
  it("reads the same trade from the socket and from REST", () => {
    expect(
      printFrom({ ...trade, market_ticker: "T", ts_ms: 1_799_180_000_250 })
    ).toEqual(expected)
    expect(
      printFrom({
        ...trade,
        ticker: "T",
        created_time: new Date(1_799_180_000_250).toISOString(),
      })
    ).toEqual(expected)
  })

  it("marks a trade that two others agreed on in private", () => {
    const message = { ...trade, market_ticker: "T", ts_ms: 5 }
    expect(printFrom({ ...message, is_block_trade: true }).block).toBe(true)
  })
})

describe("indexTickFrom", () => {
  it("unpacks the reading inside the message", () => {
    const data =
      '{"type":"value","id":"BRTI","time":1799180000000,"value":"61234.5"}'
    expect(indexTickFrom({ index_id: "BRTI", data })).toEqual({
      ts: 1_799_180_000_000,
      value: 61_234.5,
      source: "official",
    })
  })
  it.each([
    '{"time":1799180000000,"value":"0"}',
    '{"time":1799180000000,"value":"n/a"}',
    '{"value":"61234.5"}',
    "61234.5",
  ])("refuses %s", (data) => {
    expect(() => indexTickFrom({ data })).toThrow(WireError)
  })
})

describe("marketChangeFrom", () => {
  const ticker = "KXBTC15M-27JAN051530-30"
  it.each([
    [
      "the strike in words",
      { event_type: "metadata_updated", yes_sub_title: "above $61,234.50" },
      { floorStrike: 61_234.5 },
    ],
    [
      "the strike as a number",
      {
        event_type: "metadata_updated",
        strike_type: "greater_or_equal",
        floor_strike: 61_234.5,
      },
      { floorStrike: 61_234.5, floorInclusive: true },
    ],
    [
      "the strike in words when the number says something else",
      {
        event_type: "metadata_updated",
        floor_strike: 6.12345,
        yes_sub_title: "Target Price: $61,234.50",
      },
      { floorStrike: 61_234.5 },
    ],
    [
      "the strike as a number when the words cannot be read",
      {
        event_type: "metadata_updated",
        floor_strike: 61_234.5,
        yes_sub_title: "Target price: TBD",
      },
      { floorStrike: 61_234.5 },
    ],
    ["a pause", { event_type: "deactivated" }, { status: "paused" }],
    ["the end of a pause", { event_type: "activated" }, { status: "open" }],
    [
      "a new closing time, sent in seconds",
      { event_type: "close_date_updated", close_ts: 1_799_180_000 },
      { closeTs: 1_799_180_000_000 },
    ],
    [
      "the result",
      { event_type: "determined", result: "yes" },
      { status: "determined", result: "yes" },
    ],
    [
      "a result between yes and no",
      {
        event_type: "determined",
        result: "scalar",
        settlement_value: "0.4000",
      },
      { status: "determined", result: null, payout: 4_000 },
    ],
    [
      "a result between yes and no without its value",
      { event_type: "determined", result: "scalar" },
      { status: "determined", result: null },
    ],
    ["the payout", { event_type: "settled" }, { status: "settled" }],
    [
      "a new price ladder",
      {
        event_type: "price_level_structure_updated",
        price_ranges: [{ start: "0.0000", end: "1.0000", step: "0.0010" }],
      },
      { bands: [{ from: 10, to: 9_990, step: 10 }] },
    ],
  ])("reads %s", (_, message, change) => {
    expect(marketChangeFrom({ market_ticker: ticker, ...message })).toEqual({
      ticker,
      change,
    })
  })

  it.each([
    [{ event_type: "created" }],
    [{ event_type: "metadata_updated", yes_sub_title: "Target price: TBD" }],
    [{ event_type: "something new" }],
  ])("finds nothing to keep in %j", (message) => {
    expect(marketChangeFrom({ market_ticker: ticker, ...message })).toBeNull()
  })
})

describe("candleFrom", () => {
  const side = {
    open: "0.4000",
    high: "0.5000",
    low: "0.3000",
    close: "0.4500",
  }
  const long = Object.fromEntries(
    Object.entries(side).map(([name, value]) => [`${name}_dollars`, value])
  )
  const ohlc = { open: 4_000, high: 5_000, low: 3_000, close: 4_500 }

  it("reads live and archived candles alike", () => {
    const live = {
      end_period_ts: 1_799_180_000,
      yes_bid: long,
      yes_ask: long,
      price: long,
      volume_fp: "12.50",
    }
    const archived = {
      end_period_ts: 1_799_180_000,
      yes_bid: side,
      yes_ask: side,
      price: side,
      volume: "12.50",
    }
    const candle = {
      endTs: 1_799_180_000_000,
      bid: ohlc,
      ask: ohlc,
      price: ohlc,
      qty: 1_250,
    }
    expect(candleFrom(live)).toEqual(candle)
    expect(candleFrom(archived)).toEqual(candle)
  })

  it("has no trade prices for a quiet minute", () => {
    const quiet = {
      end_period_ts: 1_799_180_000,
      yes_bid: long,
      yes_ask: long,
      price: { previous_dollars: "0.4400", open_dollars: null },
      volume_fp: "0.00",
    }
    expect(candleFrom(quiet)).toMatchObject({ price: null, qty: 0 })
    expect(candleFrom({ ...quiet, price: undefined }).price).toBeNull()
    // Three prices out of four are none.
    const half = { ...long, close_dollars: null }
    expect(candleFrom({ ...quiet, price: half }).price).toBeNull()
  })
})
