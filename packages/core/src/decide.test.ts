import { describe, expect, it } from "vitest"
import { score, THRESHOLDS } from "./decide"
import type { ScoreInputs } from "./decide"
import type { MarketSpec, Quote } from "./market"
import { PAPER_LIMITS, REAL_LIMITS } from "./money"
import type { Verdict } from "./score"
import { createRandom } from "./testing/random"
import { isValidPrice, mirrorBands, tickUp, WHOLE_CENTS } from "./ticks"
import { microsFromDollars } from "./units"

const NOW = Date.UTC(2026, 11, 28, 19, 40)
const FINE_TAILS = [
  { from: 10, to: 1_000, step: 10 },
  { from: 1_000, to: 9_000, step: 100 },
  { from: 9_000, to: 9_990, step: 10 },
]

const spec: MarketSpec = {
  ticker: "WINDOW",
  eventTicker: "WINDOW",
  seriesTicker: "WINDOW",
  kind: "updown",
  title: "",
  label: "Up",
  openTs: NOW - 600_000,
  closeTs: NOW + 300_000,
  floorStrike: 50_000,
  capStrike: null,
  floorInclusive: true,
  bands: FINE_TAILS,
  fees: { kind: "quadratic", multiplier: 1 },
  shard: 0,
  status: "open",
  result: null,
  settledAt: null,
}

const quoteOf = (bid: number | null, ask: number | null): Quote => ({
  ticker: "WINDOW",
  ts: NOW - 100,
  bid,
  bidQty: bid === null ? 0 : 50_000,
  ask,
  askQty: ask === null ? 0 : 50_000,
  last: null,
})

const fairOf = (yes: number) => ({
  ticker: "WINDOW",
  ts: NOW - 400,
  yes,
  expected: 50_010,
  sd: 40,
  z: 0.25,
})

/** A clear trade: YES costs 50¢ and is worth 56¢. */
const good: ScoreInputs = {
  now: NOW,
  spec,
  quote: quoteOf(4_900, 5_000),
  fair: fairOf(0.6),
  blended: 0.56,
  modelWeight: 0.5,
  oddsError: 0.01,
  newsWindow: false,
  bankroll: microsFromDollars(10_000),
  atRisk: 0,
  kellyShare: 0.1,
}
type Trade = Extract<Verdict, { kind: "trade" }>
const trade = (changes: Partial<ScoreInputs>): Trade => {
  const { verdict } = score({ ...good, ...changes })
  if (verdict.kind !== "trade") throw new Error(`waiting: ${verdict.reason}`)
  return verdict
}
const reason = (changes: Partial<ScoreInputs>): string => {
  const { verdict } = score({ ...good, ...changes })
  return verdict.kind === "wait" ? verdict.reason : "trade"
}

describe("score", () => {
  it("buys YES when it is worth more than it costs", () => {
    // 56¢ less 50¢ less the fee of 1.75¢.
    const result = score(good)
    expect(result).toMatchObject({
      ticker: "WINDOW",
      ts: NOW,
      model: 0.6,
      market: 0.495,
      blended: 0.56,
      modelWeight: 0.5,
    })
    expect(result.edgeYes).toBeCloseTo(425, 9)
    // NO costs 51¢ and is worth 44¢.
    expect(result.edgeNo).toBeCloseTo(4_400 - 5_100 - 174.93, 9)
    expect(result.verdict).toMatchObject({
      kind: "trade",
      side: "yes",
      price: 5_000,
      // It has to keep 2¢, twice the standard error: 52¢ plus 1.75¢ leaves 2.25¢, 53¢ only 1.26¢.
      maxPrice: 5_200,
      // Kelly: (0.56 - 0.5175) / 0.4825 = 8.81%. A tenth of that is $88.08, at 51.75¢ each.
      contracts: 170.2,
    })
  })

  it("buys NO when YES is too expensive", () => {
    const quote = quoteOf(6_000, 6_100)
    const result = score({ ...good, quote, fair: fairOf(0.5), blended: 0.55 })
    // NO costs 40¢, is worth 45¢ and has a fee of 1.68¢.
    expect(result.edgeNo).toBeCloseTo(332, 9)
    expect(result.verdict).toMatchObject({
      kind: "trade",
      side: "no",
      price: 4_000,
      maxPrice: 4_100,
      // (0.45 - 0.4168) / 0.5832 = 5.69%, a tenth of it is $56.93, at 41.68¢ each.
      contracts: 136.58,
    })
  })

  it("treats both sides alike", () => {
    const mirrored = {
      quote: quoteOf(5_000, 5_100),
      fair: fairOf(0.4),
      blended: 0.44,
    }
    const { edge, ...yes } = trade({})
    const { edge: sameEdge, ...no } = trade(mirrored)
    expect(no).toEqual({ ...yes, side: "no" })
    expect(sameEdge).toBeCloseTo(edge, 9)
  })

  it("still shows the edges while it waits", () => {
    const early = score({ ...good, now: spec.openTs + 1_000 })
    expect(early.verdict.kind).toBe("wait")
    expect(early.edgeYes).toBeCloseTo(425, 9)
    const empty = score({ ...good, quote: null, fair: null, blended: null })
    expect(empty).toMatchObject({
      model: null,
      market: null,
      blended: null,
      edgeYes: null,
      edgeNo: null,
    })
    const oneSided = score({ ...good, quote: quoteOf(null, 5_000) })
    expect(oneSided).toMatchObject({ market: null, edgeNo: null })
  })
})

describe("reasons to wait", () => {
  const { openTs, closeTs } = spec
  const quote = quoteOf(4_900, 5_000)
  /** A market of a coin that the price model has no numbers for. */
  const unfitted: MarketSpec = { ...spec, coin: "NOCOIN" }
  const unknown: MarketSpec = { ...spec, kind: "other" }

  it.each<[string, Partial<ScoreInputs>]>([
    ["no_quote", { quote: null }],
    ["no_quote", { quote: quoteOf(null, 5_000) }],
    ["no_quote", { quote: quoteOf(4_900, null) }],
    ["no_quote", { quote: { ...quote, askQty: 0 } }],
    ["no_quote", { quote: { ...quote, askQty: NaN } }],
    ["no_quote", { quote: { ...quote, bidQty: 0 } }],
    ["no_quote", { spec: { ...spec, status: "paused" } }],
    ["no_quote", { spec: { ...spec, status: "unopened" } }],
    ["stale_data", { quote: { ...quote, ts: NOW - 2_001 } }],
    ["stale_data", { quote: { ...quote, ts: NOW + 2_001 } }],
    ["stale_data", { quote: { ...quote, ts: NaN } }],
    ["stale_data", { quote: quoteOf(5_000, 5_000) }],
    ["stale_data", { fair: null }],
    ["stale_data", { fair: { ...fairOf(0.6), ts: NOW - 2_001 } }],
    ["stale_data", { fair: fairOf(NaN) }],
    ["stale_data", { blended: null }],
    ["stale_data", { blended: NaN }],
    ["stale_data", { blended: 1.01 }],
    ["stale_data", { blended: -0.01 }],
    ["no_model", { spec: unfitted, fair: null }],
    // It is the one reason that does not pass, so it stands before those that do.
    ["no_model", { spec: unfitted, fair: null, quote: null }],
    ["no_model", { spec: { ...unfitted, status: "closed" }, fair: null }],
    ["no_model", { spec: { ...unfitted, closeTs: NOW + 19_999 }, fair: null }],
    ["no_model", { spec: unfitted, fair: null, newsWindow: true }],
    // Nobody knows what a market of an unknown kind is about. Not even odds that somebody made for it count.
    ["no_model", { spec: unknown, fair: null }],
    ["no_model", { spec: unknown }],
    ["no_model", { spec: { ...unknown, status: "closed" }, quote: null }],
    // A coin with numbers whose odds are away has an old price, and so has Bitcoin, which a market without a coin is about.
    ["stale_data", { spec: { ...spec, coin: "ETH" }, fair: null }],
    ["stale_data", { spec: { ...spec, coin: "BTC" }, fair: null }],
    ["just_opened", { spec: { ...spec, openTs: NOW - 89_999 } }],
    ["closing", { spec: { ...spec, closeTs: NOW + 19_999 } }],
    ["closing", { spec: { ...spec, closeTs: NOW - 1 } }],
    ["news_window", { newsWindow: true }],
    ["wide_spread", { quote: quoteOf(4_790, 5_000) }],
    ["fair_price", { fair: fairOf(0.51), blended: 0.5 }],
    ["unproven", { modelWeight: 0, blended: 0.495 }],
    ["unproven", { modelWeight: 0 }],
    ["unproven", { oddsError: null }],
    ["unproven", { oddsError: 0.03 }],
    ["unproven", { oddsError: NaN }],
    ["unproven", { oddsError: -0.01 }],
  ])("%s", (expected, changes) => {
    expect(reason(changes)).toBe(expected)
  })

  it("judges a coin without numbers like any other once it has odds from somewhere", () => {
    expect(reason({ spec: unfitted })).toBe("trade")
    expect(reason({ spec: unfitted, quote: null })).toBe("no_quote")
  })

  it("trades right up to each limit", () => {
    expect(reason({ quote: { ...quote, ts: NOW - 2_000 } })).toBe("trade")
    expect(reason({ fair: { ...fairOf(0.6), ts: NOW - 2_000 } })).toBe("trade")
    expect(reason({ spec: { ...spec, openTs: NOW - 90_000 } })).toBe("trade")
    expect(reason({ spec: { ...spec, closeTs: NOW + 20_000 } })).toBe("trade")
    expect(reason({ quote: quoteOf(4_800, 5_000) })).toBe("trade")
    // The smallest order at Kalshi is a hundredth of a contract.
    expect(trade({ quote: { ...quote, askQty: 1 } }).contracts).toBe(0.01)
    // The edge is 4.25¢: exactly twice this error.
    expect(reason({ oddsError: 0.02124 })).toBe("trade")
    expect(reason({ oddsError: 0.02126 })).toBe("unproven")
    // 53¢ less 50¢ less 1.75¢ leaves more than a cent, 52.7¢ does not.
    expect(reason({ oddsError: 0, blended: 0.5276 })).toBe("trade")
    expect(reason({ oddsError: 0, blended: 0.5274 })).toBe("unproven")
  })

  it("is never looser than the limits that a bot starts with, which would refuse the order", () => {
    for (const { maxQuoteAgeMs, minSecondsToClose } of [
      PAPER_LIMITS,
      REAL_LIMITS,
    ]) {
      expect(THRESHOLDS.maxQuoteAgeMs).toBeLessThanOrEqual(
        maxQuoteAgeMs ?? Infinity
      )
      expect(THRESHOLDS.secondsBeforeClose).toBeGreaterThanOrEqual(
        minSecondsToClose ?? 0
      )
    }
  })

  it("names the clock first: near the ends of a window, missing prices are normal", () => {
    const missing = { quote: null, fair: null, blended: null }
    expect(reason({ ...missing, now: openTs + 1_000 })).toBe("just_opened")
    expect(reason({ ...missing, now: closeTs - 1_000 })).toBe("closing")
  })
})

describe("what can never happen", () => {
  const random = createRandom(3)
  const pick = <T>(...options: T[]): T =>
    options[Math.floor(random.uniform() * options.length)] as T
  const maybe = (chance: number): boolean => random.uniform() < chance
  /** Hundredths of a contract on offer, sometimes none. */
  const offered = (): number =>
    maybe(0.02) ? 0 : Math.ceil(200_000 * random.uniform())

  /** Mostly sound inputs with something out of line now and then. */
  function randomInputs(): ScoreInputs {
    const bands = pick(FINE_TAILS, WHOLE_CENTS)
    const step = pick(100, 100, 100, 200, 300)
    const bid = 100 + 100 * Math.floor(random.uniform() * 95)
    const market = (bid + step / 2) / 10_000
    const model = Math.min(1, Math.max(0, market + 0.08 * random.normal()))
    const modelWeight = pick(0, 0.2, 0.6, 1)
    return {
      now: NOW,
      spec: {
        ...spec,
        kind: pick("updown", "above", "range"),
        bands,
        openTs: NOW - pick(60_000, 200_000, 600_000, 600_000),
        closeTs: NOW + pick(10_000, 100_000, 300_000, 300_000),
        status: maybe(0.95) ? "open" : "paused",
      },
      quote: maybe(0.95)
        ? {
            ticker: "WINDOW",
            ts: NOW - pick(0, 500, 1_900, 2_100),
            bid: maybe(0.95) ? bid : null,
            bidQty: offered(),
            ask: maybe(0.95) ? bid + step : null,
            askQty: offered(),
            last: null,
          }
        : null,
      fair: maybe(0.95)
        ? { ...fairOf(model), ts: NOW - pick(0, 900, 1_900, 2_100) }
        : null,
      blended: maybe(0.97) ? market + modelWeight * (model - market) : null,
      modelWeight,
      oddsError: maybe(0.9) ? 0.02 * random.uniform() : null,
      newsWindow: maybe(0.05),
      bankroll: microsFromDollars(pick(0.1, 1, 50, 1_000, 100_000)),
      atRisk: microsFromDollars(pick(0, 0, 5, 300)),
      kellyShare: pick(0.05, 0.1, 0.5, 1),
      maxTrade: pick(null, null, microsFromDollars(5), microsFromDollars(250)),
    }
  }
  const samples = Array.from({ length: 20_000 }, randomInputs)

  it("trades exactly when every rule is met and there is room for a hundredth of a contract", () => {
    const allowed = ({ now, spec, quote, fair, ...rest }: ScoreInputs) => {
      const { blended, oddsError, modelWeight, newsWindow } = rest
      if (!quote?.bid || !quote.ask || !fair || blended === null) return false
      const fee = (price: number) => (0.07 * price * (10_000 - price)) / 10_000
      const edge = Math.max(
        10_000 * blended - quote.ask - fee(quote.ask),
        quote.bid - 10_000 * blended - fee(quote.bid)
      )
      return (
        spec.status === "open" &&
        now - spec.openTs >= 90_000 &&
        spec.closeTs - now >= 20_000 &&
        now - quote.ts <= 2_000 &&
        now - fair.ts <= 2_000 &&
        quote.ask - quote.bid <= 200 &&
        quote.bidQty > 0 &&
        quote.askQty > 0 &&
        !newsWindow &&
        modelWeight > 0 &&
        oddsError !== null &&
        edge >= 100 &&
        edge >= 20_000 * oddsError
      )
    }
    const isTrade = (s: ScoreInputs) => score(s).verdict.kind === "trade"
    const worthwhile = samples.filter(allowed)
    expect(worthwhile.filter(isTrade).length).toBeGreaterThan(500)
    // More money is all that the others were missing.
    const rich = {
      bankroll: microsFromDollars(1e6),
      atRisk: 0,
      maxTrade: null,
    }
    for (const inputs of samples) {
      const { verdict } = score(inputs)
      const hasNoRoom = verdict.kind === "wait" && verdict.reason === "no_room"
      expect(isTrade(inputs) || hasNoRoom).toBe(allowed(inputs))
      if (hasNoRoom) expect(isTrade({ ...inputs, ...rich })).toBe(true)
    }
  })

  it("is a trade while the model has no weight, whatever the blend claims", () => {
    const trades = samples
      .flatMap((s) => [s, { ...s, blended: 0.001 }, { ...s, blended: 0.999 }])
      .map((inputs) => ({ ...inputs, modelWeight: 0 }))
      .filter((inputs) => score(inputs).verdict.kind === "trade")
    expect(trades).toEqual([])
  })

  it("names the highest valid price that still leaves enough", () => {
    for (const inputs of samples) {
      const { verdict } = score(inputs)
      if (verdict.kind !== "trade") continue
      const { side, price, maxPrice } = verdict
      const { bands } = inputs.spec
      const valid = side === "yes" ? bands : mirrorBands(bands)
      const worth =
        10_000 *
        (side === "yes" ? (inputs.blended ?? 0) : 1 - (inputs.blended ?? 0))
      const left = (paid: number) =>
        worth - paid - (0.07 * paid * (10_000 - paid)) / 10_000
      const needed = Math.max(100, 20_000 * (inputs.oddsError ?? 0))
      expect(isValidPrice(maxPrice, valid)).toBe(true)
      expect(maxPrice).toBeGreaterThanOrEqual(price)
      expect(left(maxPrice)).toBeGreaterThanOrEqual(needed - 1e-6)
      const next = tickUp(maxPrice, valid)
      if (next !== null) expect(left(next)).toBeLessThan(needed)
    }
  })

  it("suggests exactly what the bankroll, the person's size and the offer allow, to the hundredth of a contract", () => {
    let limited = 0
    for (const inputs of samples) {
      const { verdict } = score(inputs)
      if (verdict.kind !== "trade") continue
      const { side, price, contracts } = verdict
      const { bankroll, atRisk, quote, kellyShare = 1, maxTrade } = inputs
      /** Millionths of a dollar for so many hundredths, with the fee. Balances move in hundredths of a cent. */
      const paid = (qty: number) =>
        100 *
        Math.ceil((qty * price * (1_000_000 + 7 * (10_000 - price))) / 1e8)
      const each = price + (0.07 * price * (10_000 - price)) / 10_000
      const yes = inputs.blended ?? 0
      const chance = side === "yes" ? yes : 1 - yes
      const kelly = (chance * 10_000 - each) / (10_000 - each)
      const money = Math.min(
        kellyShare * kelly * bankroll,
        bankroll - atRisk,
        maxTrade ?? Infinity
      )
      const most = (side === "yes" ? quote?.askQty : quote?.bidQty) ?? 0
      const qty = Math.round(contracts * 100)
      expect(contracts).toBe(qty / 100)
      expect(qty).toBeGreaterThan(0)
      expect(qty).toBeLessThanOrEqual(most)
      expect(paid(qty)).toBeLessThanOrEqual(money)
      // One hundredth more is not on offer, or costs more than the money that is there.
      if (qty === most) continue
      expect(paid(qty + 1)).toBeGreaterThan(money)
      limited++
    }
    expect(limited).toBeGreaterThan(200)
  })
})

describe("the most still worth paying", () => {
  // YES has fine steps below 10¢ only, so NO has them above 90¢ only.
  const lopsided: MarketSpec = {
    ...spec,
    bands: [
      { from: 10, to: 1_000, step: 10 },
      { from: 1_000, to: 9_900, step: 100 },
    ],
  }

  it("follows the price steps of the side that is bought", () => {
    // NO is worth 10¢ and has to keep a cent: 8.4¢ would be worth it, but NO moves in whole cents there.
    const no = { quote: quoteOf(9_400, 9_500), blended: 0.9, oddsError: 0 }
    expect(trade({ ...no, spec: lopsided }).maxPrice).toBe(800)
    const yes = { quote: quoteOf(500, 600), blended: 0.1, oddsError: 0 }
    expect(trade({ ...yes, spec: lopsided }).maxPrice).toBe(840)
  })
})

describe("how much to buy", () => {
  /** Money for a trade at 50¢ and a fee of 1.75¢ that is worth 56¢: the Kelly stake is 8.81% of the bankroll. */
  const all = { quote: { ...quoteOf(4_900, 5_000), askQty: 5_000_000 } }

  it("is any share of the Kelly stake, also more than the whole of it", () => {
    const kelly = (0.56 - 0.5175) / (1 - 0.5175)
    for (const kellyShare of [0.0123, 0.1, 0.5, 0.75, 1, 1.5, 2.5])
      expect(trade({ ...all, kellyShare }).contracts, `${kellyShare}`).toBe(
        Math.floor((kellyShare * kelly * 1_000_000) / 0.5175) / 100
      )
    expect(trade({ ...all, kellyShare: undefined }).contracts).toBe(
      trade({ ...all, kellyShare: 1 }).contracts
    )
  })

  it("spends all the money that is left when the share asks for more", () => {
    // Twenty times the Kelly stake of 8.81% is more than the bankroll of $10,000.
    // $10,000 at 51.75¢ each.
    const most = 19_323.67
    expect(trade({ ...all, kellyShare: 20 }).contracts).toBe(most)
    expect(trade({ ...all, kellyShare: 1_000 }).contracts).toBe(most)
  })

  it("follows the edge at every price, with no ceiling of its own", () => {
    // Worth twice its price of 5¢, for a contract that wins once in ten times.
    const cheap = { ...quoteOf(490, 500), askQty: 50_000_000 }
    const inputs = { quote: cheap, blended: 0.1, kellyShare: 1 }
    const paid = 0.05 + 0.07 * 0.05 * 0.95
    const kelly = (0.1 - paid) / (1 - paid)
    expect(trade(inputs).contracts).toBe(
      Math.floor((kelly * 1_000_000) / paid) / 100
    )
    expect(
      trade({ ...inputs, spec: { ...spec, kind: "range" } }).contracts
    ).toBe(trade(inputs).contracts)
  })

  it("is cut to the largest trade, when there is one", () => {
    const whole = { ...all, kellyShare: 1 }
    const contracts = (maxTrade: number | null) =>
      trade({ ...whole, maxTrade }).contracts
    expect(contracts(microsFromDollars(20))).toBe(38.64)
    expect(contracts(microsFromDollars(5.175))).toBe(10)
    expect(contracts(microsFromDollars(0.51))).toBe(0.98)
    expect(contracts(null)).toBe(trade(whole).contracts)
    expect(contracts(microsFromDollars(10_000))).toBe(trade(whole).contracts)
    // Half a cent is less than a hundredth of a contract costs: 0.5175¢.
    expect(reason({ ...whole, maxTrade: microsFromDollars(0.005) })).toBe(
      "no_room"
    )
  })

  it("spends no money twice on contracts that close together", () => {
    // $20 of the $10,000 are left, at 51.75¢ each.
    const left = { ...all, kellyShare: 1 }
    expect(trade({ ...left, atRisk: microsFromDollars(9_980) }).contracts).toBe(
      38.64
    )
    expect(trade({ atRisk: microsFromDollars(500) }).contracts).toBe(
      trade({}).contracts
    )
    expect(reason({ ...left, atRisk: microsFromDollars(10_000) })).toBe(
      "no_room"
    )
    expect(reason({ ...left, atRisk: microsFromDollars(20_000) })).toBe(
      "no_room"
    )
  })

  it("never suggests more than is on offer", () => {
    const quote = { ...quoteOf(4_900, 5_000), askQty: 1_250 }
    expect(trade({ quote }).contracts).toBe(12.5)
  })

  it("is a part of a contract when the money does not pay for a whole one", () => {
    // A tenth of the Kelly bet is 0.88% of the bankroll, and a contract costs 51.75¢.
    expect(trade({ bankroll: microsFromDollars(59) }).contracts).toBe(1)
    expect(trade({ bankroll: microsFromDollars(58) }).contracts).toBe(0.98)
    // Half of the bet on an account of one dollar is 4.4¢.
    expect(
      trade({ bankroll: microsFromDollars(1), kellyShare: 0.5 }).contracts
    ).toBe(0.08)
  })

  it("is a trade only when there is money for a hundredth of a contract", () => {
    // It costs 0.5175¢, and a balance moves in hundredths of a cent: 0.52¢. A tenth of the bet is 0.528¢, then 0.5197¢.
    expect(trade({ bankroll: microsFromDollars(0.6) }).contracts).toBe(0.01)
    expect(reason({ bankroll: microsFromDollars(0.59) })).toBe("no_room")
    expect(reason({ bankroll: 0 })).toBe("no_room")
    expect(reason({ bankroll: NaN })).toBe("no_room")
  })
})
