import { describe, expect, it } from "vitest"
import type { Lock } from "../desk"
import type { MarketSpec, Quote } from "../market"
import { createRandom } from "../testing/random"
import { WHOLE_CENTS } from "../ticks"
import { qtyFromContracts } from "../units"
import { fairValue, oddsFrom } from "./fair-value"
import type { Distribution } from "./fair-value"
import {
  findLocks,
  impliedDistribution,
  ladderBuckets,
  type Rung,
} from "./ladder"

const NOW = Date.UTC(2026, 11, 28, 19, 30)
const CLOSE = NOW + 1_800_000

function contract(changes: Partial<MarketSpec>): MarketSpec {
  return {
    ticker: "",
    eventTicker: "EVENT",
    seriesTicker: "SERIES",
    kind: "above",
    title: "",
    label: "",
    openTs: NOW - 1_800_000,
    closeTs: CLOSE,
    floorStrike: null,
    capStrike: null,
    floorInclusive: true,
    bands: WHOLE_CENTS,
    fees: { kind: "quadratic", multiplier: 1 },
    shard: 0,
    status: "open",
    result: null,
    settledAt: null,
    ...changes,
  }
}

/** "$50,100 or above", which Kalshi stores as above 50,099.99. */
const above = (strike: number): MarketSpec =>
  contract({
    ticker: `above-${strike}`,
    floorStrike: strike - 0.01,
    floorInclusive: false,
  })

/** From `from` up to a cent below `to`. Null leaves that side open. */
const between = (from: number | null, to: number | null): MarketSpec =>
  contract({
    ticker: `range-${from}-${to}`,
    kind: "range",
    floorStrike: from,
    capStrike: to === null ? null : to - 0.01,
  })

const cents = (value: number): number => Math.round(value * 100)

function quoted(
  spec: MarketSpec,
  bid: number | null,
  ask: number | null,
  contracts = 10,
  ts = NOW
): Rung {
  const qty = qtyFromContracts(contracts)
  const quote: Quote = {
    ticker: spec.ticker,
    ts,
    bid: bid === null ? null : cents(bid),
    bidQty: bid === null ? 0 : qty,
    ask: ask === null ? null : cents(ask),
    askQty: ask === null ? 0 : qty,
    last: null,
  }
  return { spec, quote }
}

const strikes = Array.from({ length: 25 }, (_, i) => 48_800 + 100 * i)

/** Quotes one or two cents wide around the odds of `truth`. */
function ladder(truth: Distribution, spread = 1): Rung[] {
  return strikes.map((strike) => {
    const odds = 100 * oddsFrom(strike * 100, truth, 5, 100)
    const bid = Math.round(odds - spread / 2)
    return quoted(
      above(strike),
      bid >= 1 ? bid : null,
      bid + spread <= 99 ? bid + spread : null
    )
  })
}

describe("odds for a whole ladder from one forecast", () => {
  const forecast = { ts: NOW, closeTs: CLOSE, mean: 50_037.12, sd: 180 }
  const yes = (spec: MarketSpec): number =>
    fairValue(spec, forecast)?.yes ?? NaN

  it("never makes a higher strike likelier", () => {
    const odds = strikes.map((strike) => yes(above(strike)))
    for (const [i, chance] of odds.slice(1).entries())
      expect(chance).toBeLessThan(odds[i] ?? 0)
  })

  it("adds up to one over all ranges, and to the odds above each strike", () => {
    const ranges = [
      between(null, 48_800),
      ...strikes.slice(1).map((to, i) => between(strikes[i] ?? 0, to)),
      between(51_200, null),
    ]
    let total = 0
    for (const range of ranges.reverse()) {
      total += yes(range)
      const from = range.floorStrike
      expect(total).toBeCloseTo(from === null ? 1 : yes(above(from)), 12)
    }
  })
})

describe("impliedDistribution", () => {
  it.each([
    { mean: 50_037, sd: 120 },
    { mean: 49_410, sd: 260 },
    { mean: 50_333, sd: 600 },
  ])("finds the middle and the spread behind the quotes: %o", (truth) => {
    const implied = impliedDistribution(ladder(truth, 2))
    expect(Math.abs((implied?.mean ?? 0) - truth.mean)).toBeLessThan(
      0.03 * truth.sd
    )
    expect((implied?.sd ?? 0) / truth.sd).toBeCloseTo(1, 1)
  })

  it("lands within half a percent of a standard deviation on ordinary ladders", () => {
    const random = createRandom(5)
    const rounds = 300
    let middle = 0
    let spread = 0
    for (let round = 0; round < rounds; round++) {
      const mean = 50_000 + 100 * random.normal()
      const sd = 120 + 400 * random.uniform()
      const implied = impliedDistribution(
        strikes.map((strike) => {
          const odds = 100 * oddsFrom(strike * 100, { mean, sd }, 5, 100)
          // Far strikes are quoted at a cent or two however unlikely they are.
          const middle = Math.max(
            1.5,
            Math.min(98, odds + 0.4 * random.normal())
          )
          const bid = Math.round(middle - 0.5)
          return quoted(above(strike), bid, bid + 1)
        })
      )
      middle += Math.abs((implied?.mean ?? NaN) - mean) / sd / rounds
      spread += Math.abs((implied?.sd ?? NaN) / sd - 1) / rounds
    }
    expect(middle).toBeLessThan(0.0045)
    expect(spread).toBeLessThan(0.0085)
  })

  const truth = { mean: 50_037, sd: 260 }
  const rungs = ladder(truth)
  const near = (implied: Distribution | null): void => {
    expect(Math.abs((implied?.mean ?? 0) - truth.mean)).toBeLessThan(10)
    expect(Math.abs((implied?.sd ?? 0) - truth.sd)).toBeLessThan(10)
  }

  it("does without most of the quotes", () => {
    near(
      impliedDistribution(
        rungs.map((rung, i) => (i % 3 === 0 ? rung : { ...rung, quote: null }))
      )
    )
  })

  it("is not fooled by a few wrong quotes", () => {
    const wrong = new Map([
      [50_000, 90],
      [50_200, 80],
      [49_700, 12],
    ])
    const spoiled = rungs.map((rung) => {
      const strike = Math.round(rung.spec.floorStrike ?? 0)
      const bid = wrong.get(strike)
      return bid === undefined ? rung : quoted(rung.spec, bid, bid + 1)
    })
    expect(spoiled.filter((rung, i) => rung !== rungs[i])).toHaveLength(3)
    near(impliedDistribution(spoiled))
  })

  it("leaves out one-sided, crossed and wide quotes, and ranges", () => {
    near(
      impliedDistribution([
        ...rungs,
        quoted(above(50_050), 20, null),
        quoted(above(50_060), 80, 20),
        quoted(above(50_070), 10, 30),
        quoted(between(50_000, 50_100), 40, 41),
        quoted({ ...above(50_080), kind: "other" }, 10, 11),
      ])
    )
  })

  it("never counts them, even when they agree on something else and outnumber the rest", () => {
    const three = rungs.filter((_, i) => [10, 12, 14].includes(i))
    const elsewhere = { mean: 49_200, sd: 700 }
    const others = ladder(elsewhere, 2).filter((_, i) => i % 2 === 1)
    const requoted = (change: (bid: number) => [number, number]) =>
      others.flatMap(({ spec, quote }) =>
        quote?.bid ? [quoted(spec, ...change(quote.bid / 100))] : []
      )
    const wide = requoted((bid) => [bid - 2, bid + 4])
    const crossed = requoted((bid) => [bid + 2, bid])
    const ranges = requoted((bid) => [bid, bid + 2]).map((rung) => ({
      ...rung,
      spec: {
        ...rung.spec,
        kind: "range" as const,
        floorInclusive: true,
        capStrike: 90_000,
      },
    }))
    for (const decoys of [wide, crossed, ranges]) {
      expect(decoys.length).toBeGreaterThan(5)
      near(impliedDistribution([...three, ...decoys]))
    }
    // Prices that rise with the strike agree on a line too, but on an impossible one.
    const rising = [10, 25, 45, 65, 85].map((bid, i) =>
      quoted(above(49_050 + 700 * i), bid, bid + 1)
    )
    near(impliedDistribution([...three, ...rising]))
  })

  it("needs three quotes that agree", () => {
    const three = rungs.filter(({ spec }) =>
      ["above-49900", "above-50000", "above-50200"].includes(spec.ticker)
    )
    near(impliedDistribution(three))
    expect(impliedDistribution(three.slice(1))).toBeNull()
    const [first, ...others] = three
    if (!first) throw new Error("no rung")
    expect(
      impliedDistribution([quoted(first.spec, 5, 6), ...others])
    ).toBeNull()
    expect(impliedDistribution([])).toBeNull()
  })

  it("has no answer when higher strikes cost more", () => {
    const upsideDown = [20, 40, 60, 80].map((bid, i) =>
      quoted(above(50_000 + 100 * i), bid, bid + 1)
    )
    expect(impliedDistribution(upsideDown)).toBeNull()
  })
})

describe("ladderBuckets", () => {
  const model = { mean: 50_020, sd: 150 }
  const market = { mean: 49_990, sd: 200 }

  it("splits all prices at the strikes, lowest first", () => {
    const specs = [50_200, 50_100, 50_000].map(above)
    const buckets = ladderBuckets(specs, model, market)
    expect(buckets.map(({ from, to }) => [from, to])).toEqual([
      [null, 50_000],
      [50_000, 50_100],
      [50_100, 50_200],
      [50_200, null],
    ])
    for (const source of ["model", "market"] as const)
      expect(
        buckets.reduce((sum, bucket) => sum + (bucket[source] ?? NaN), 0)
      ).toBeCloseTo(1, 12)
  })

  it("agrees with the odds of the range contracts", () => {
    const forecast = { ts: NOW, closeTs: CLOSE, ...model }
    const [, bucket] = ladderBuckets([50_000, 50_100].map(above), model, null)
    expect(bucket?.model).toBeCloseTo(
      fairValue(between(50_000, 50_100), forecast)?.yes ?? NaN,
      12
    )
    expect(bucket?.market).toBeNull()
  })

  it("tells the levels of a coin apart that costs less than a dollar", () => {
    const levels = [0.7599, 0.7549, 0.7499].map((floorStrike) =>
      contract({ floorStrike, floorInclusive: false, decimals: 4 })
    )
    const cheap = { mean: 0.7551, sd: 0.004 }
    const buckets = ladderBuckets(levels, cheap, null)
    expect(buckets.map(({ from, to }) => [from, to])).toEqual([
      [null, 0.75],
      [0.75, 0.755],
      [0.755, 0.76],
      [0.76, null],
    ])
    // Its quotes say where it will end.
    const rungs = levels.map((spec) => {
      const odds = oddsFrom(
        Math.round((spec.floorStrike ?? 0) * 10_000) + 1,
        cheap,
        5,
        10_000
      )
      const bid = Math.round(100 * odds - 0.5)
      return quoted(spec, bid, bid + 1)
    })
    expect(impliedDistribution(rungs)?.mean).toBeCloseTo(cheap.mean, 3)
  })

  it("is empty without strikes", () => {
    expect(ladderBuckets([], model, market)).toEqual([])
    expect(ladderBuckets([contract({})], model, market)).toEqual([])
  })
})

describe("findLocks", () => {
  const roundedUp = (value: number, step: number): number =>
    value + ((step - (value % step)) % step)
  /**
   * What one order of `qty` hundredths of a contract takes out of the account, in millionths of a dollar. The
   * fee is 7% of price times one minus price, rounded up to a millionth, and all of it is rounded up to a
   * hundredth of a cent. Worked out here on its own, in whole numbers only.
   */
  const paidInAll = (price: number, qty: number): number => {
    const fee = roundedUp(7 * qty * price * (10_000 - price), 1_000_000)
    return roundedUp(price * qty + fee / 1_000_000, 100)
  }
  /** What is left of `payout` price units for each set when ten sets are bought, one order for each of `prices`. */
  const leftOfTen = (payout: number, prices: number[]): number =>
    prices.reduce(
      (left, price) => left - paidInAll(price, 1_000),
      payout * 1_000
    ) / 1_000
  const legs = (lock: Lock | undefined): string[] =>
    (lock?.legs ?? [])
      .map(({ ticker, side, price }) => `${side} ${ticker} ${price}`)
      .sort()

  it("finds a lower strike that is cheaper than a higher one", () => {
    const locks = findLocks(
      [
        quoted(above(50_000), 38, 40, 7),
        quoted(above(50_100), 50, 52, 12),
        quoted(above(50_200), 30, 32),
      ],
      NOW
    )
    expect(locks).toHaveLength(1)
    expect(legs(locks[0])).toEqual([
      "no above-50100 5000",
      "yes above-50000 4000",
    ])
    // One of the two always pays: $1 less 40¢, 50¢ and the fees of 1.68¢ and 1.75¢.
    expect(locks[0]).toMatchObject({ profit: 657, qty: 700 })
  })

  it("counts a part of a set, with what rounding takes from an order that small", () => {
    const profits = (contracts: number, bid: number) =>
      findLocks(
        [
          quoted(above(50_000), 38, 40, contracts),
          quoted(above(50_100), bid, bid + 2),
        ],
        NOW
      ).map(({ profit, qty }) => [qty, profit])
    // Half a set costs 20.84¢ and 25.875¢. The second is rounded up by 0.005¢, a hundredth of a cent for a whole set.
    expect(profits(0.5, 50)).toEqual([[50, 656]])
    // A hundredth costs 0.4168¢ and 0.5175¢, and 0.42¢ and 0.52¢ are paid: 57 more for a whole set.
    expect(profits(0.01, 50)).toEqual([[1, 600]])
    // NO for 56¢ leaves 59 of a whole set, 50 of a tenth, and nothing of a hundredth.
    expect(profits(1, 44)).toEqual([[100, 59]])
    expect(profits(0.1, 44)).toEqual([[10, 50]])
    expect(profits(0.01, 44)).toEqual([])
  })

  it("lists a set exactly when it leaves money in the account, and never one that makes nothing", () => {
    /** YES of the lower strike for `yes` cents and NO of the higher one for `no` cents. */
    const listed = (yes: number, no: number, qty: number) =>
      findLocks(
        [
          quoted(above(50_000), yes - 1, yes, qty / 100),
          quoted(above(50_100), 100 - no, 101 - no, 10),
        ],
        NOW
      )
    // 0.07 contracts for 6¢ and 93¢ cost 0.45¢ and 6.55¢ with their fees, and one of the two pays 7¢.
    expect(paidInAll(600, 7) + paidInAll(9_300, 7)).toBe(70_000)
    expect(listed(6, 93, 7)).toEqual([])

    let [withNothing, withProfit] = [0, 0]
    for (let yes = 2; yes <= 97; yes++)
      for (let no = Math.max(2, 93 - yes); no <= 99 - yes; no++)
        for (const qty of [
          1, 2, 3, 5, 7, 10, 30, 50, 70, 99, 100, 250, 1_000,
        ]) {
          const whole = paidInAll(yes * 100, 100) + paidInAll(no * 100, 100)
          // The search goes by the price of one whole set.
          if (whole >= 1_000_000) continue
          const made =
            10_000 * qty - paidInAll(yes * 100, qty) - paidInAll(no * 100, qty)
          if (made === 0) withNothing += 1
          if (made > 0) withProfit += 1
          expect(listed(yes, no, qty), `${yes} and ${no}, ${qty}`).toEqual(
            made > 0
              ? [expect.objectContaining({ profit: made / qty, qty })]
              : []
          )
        }
    expect(Math.min(withNothing, withProfit)).toBeGreaterThan(20)
  })

  it("looks further when rounding takes all that the smallest offer would make", () => {
    const locks = findLocks(
      [
        quoted(above(49_900), 38, 40, 5),
        quoted(above(50_000), 38, 40, 0.01),
        quoted(above(50_100), 44, 46),
      ],
      NOW
    )
    expect(locks.map(legs)).toEqual([
      ["no above-50100 5600", "yes above-49900 4000"],
    ])
    // Five sets cost $2.084 and $2.88624 with their fees. The second is rounded up to $2.8863.
    expect(locks[0]).toMatchObject({ profit: 297 / 5, qty: 500 })
  })

  it("finds nothing when the fees eat the difference", () => {
    const quotes = (bid: number) => [
      quoted(above(50_000), 38, 40),
      quoted(above(50_100), bid, bid + 2),
    ]
    expect(findLocks(quotes(43), NOW)).toEqual([])
    expect(findLocks(quotes(44), NOW)).toHaveLength(1)
  })

  it("buys every range when together they cost less than a dollar", () => {
    const ranges = [
      quoted(between(null, 50_000), 18, 20),
      quoted(between(50_000, 50_100), 28, 30),
      quoted(between(50_100, 50_200), 24, 26),
      quoted(between(50_200, null), 13, 15),
    ]
    const [lock, ...others] = findLocks(ranges, NOW)
    expect(others).toEqual([])
    expect(lock?.legs.map(({ side }) => side)).toEqual(Array(4).fill("yes"))
    expect(lock).toMatchObject({
      profit: leftOfTen(10_000, [2_000, 3_000, 2_600, 1_500]),
      qty: 1_000,
    })
    expect(findLocks(ranges.slice(1), NOW)).toEqual([])
  })

  it("sells every range when together they bring in more than a dollar", () => {
    const [lock] = findLocks(
      [
        quoted(between(null, 50_000), 30, 32),
        quoted(between(50_000, 50_100), 40, 42),
        quoted(between(50_100, null), 38, 40),
      ],
      NOW
    )
    // All but one of the NO contracts pay.
    expect(legs(lock)).toEqual([
      "no range-50000-50100 6000",
      "no range-50100-null 6200",
      "no range-null-50000 7000",
    ])
    expect(lock?.profit).toBe(leftOfTen(20_000, [6_000, 6_200, 7_000]))
  })

  it("compares ranges with strikes", () => {
    const [lock] = findLocks(
      [
        quoted(above(50_000), 60, 61),
        quoted(above(50_100), 39, 40),
        quoted(between(50_000, 50_100), 8, 10),
      ],
      NOW
    )
    expect(legs(lock)).toEqual([
      "no above-50000 4000",
      "yes above-50100 4000",
      "yes range-50000-50100 1000",
    ])
  })

  it("does not count a contract on offer twice", () => {
    const locks = findLocks(
      [
        quoted(above(50_000), 28, 30, 10),
        quoted(above(50_100), 60, 62, 4),
        quoted(above(50_200), 50, 52, 25),
      ],
      NOW
    )
    const cheap = locks.filter(({ legs }) =>
      legs.some(({ ticker }) => ticker === "above-50000")
    )
    expect(cheap.map(({ qty }) => qty).sort((a, b) => a - b)).toEqual([
      400, 600,
    ])
    const worth = locks.map(({ profit, qty }) => profit * qty)
    expect(worth).toEqual([...worth].sort((a, b) => b - a))
  })

  it("only trusts fresh quotes of open contracts with something on offer", () => {
    const cheap = above(50_000)
    const dear = quoted(above(50_100), 50, 52)
    const count = (rung: Rung) => findLocks([rung, dear], NOW).length
    expect(count(quoted(cheap, 38, 40))).toBe(1)
    expect(count(quoted(cheap, 38, 40, 10, NOW - 5_000))).toBe(1)
    expect(count(quoted(cheap, 38, 40, 10, NOW - 5_001))).toBe(0)
    expect(count(quoted(cheap, 38, 40, 10, NOW + 5_001))).toBe(0)
    expect(count(quoted({ ...cheap, status: "paused" }, 38, 40))).toBe(0)
    expect(count(quoted(cheap, 40, 40))).toBe(0)
    expect(count(quoted(cheap, 38, 40, 0.99))).toBe(1)
    expect(count(quoted(cheap, 38, 40, 0))).toBe(0)
    expect(count({ spec: cheap, quote: null })).toBe(0)
  })

  it("never compares contracts that close at different times", () => {
    const later = { ...above(50_000), closeTs: CLOSE + 3_600_000 }
    const rungs = [quoted(later, 38, 40), quoted(above(50_100), 50, 52)]
    expect(findLocks(rungs, NOW)).toEqual([])
  })

  it("finds a lock exactly when some combination of trades has one", () => {
    const random = createRandom(11)
    const specs = [
      above(50_000),
      above(50_100),
      above(50_200),
      between(null, 50_000),
      between(50_000, 50_100),
      between(50_100, 50_200),
      between(50_200, null),
    ]
    const outcomes = [49_950, 50_050, 50_150, 50_250]
    const maybe = (price: number): number | null =>
      price >= 1 && price <= 99 && random.uniform() < 0.9 ? price : null

    /** What `qty` in one order earn at each outcome after the fee, in millionths of a dollar, or null when nobody sells it. */
    function earnings({ spec, quote }: Rung, side: "yes" | "no", qty = 100) {
      const offer = side === "yes" ? quote?.ask : quote?.bid
      if (offer === null || offer === undefined) return null
      const price = side === "yes" ? offer : 10_000 - offer
      return outcomes.map((outcome) => {
        const inside =
          outcome > (spec.floorStrike ?? 0) &&
          outcome < (spec.capStrike ?? Infinity)
        const pays = inside === (side === "yes") ? 10_000 * qty : 0
        return pays - paidInAll(price, qty)
      })
    }
    const add = (a: number[], b: number[]) => a.map((v, i) => v + (b[i] ?? 0))
    const nothing = outcomes.map(() => 0)

    let withLock = 0
    for (let round = 0; round < 250; round++) {
      const sd = 60 + 150 * random.uniform()
      const rungs = specs.map((spec) => {
        const truth = { ts: 0, closeTs: CLOSE, mean: 50_100, sd }
        const middle =
          100 * (fairValue(spec, truth)?.yes ?? 0) + 5 * random.normal()
        const bid = maybe(Math.round(middle - 1 - random.uniform()))
        const ask = maybe(Math.round(middle + 1 + random.uniform()))
        return quoted(spec, bid, ask, 1 + Math.floor(20 * random.uniform()))
      })

      const locks = findLocks(rungs, NOW)
      const left = new Map(
        rungs.flatMap(({ spec, quote }) => [
          [`yes ${spec.ticker}`, quote?.askQty ?? 0],
          [`no ${spec.ticker}`, quote?.bidQty ?? 0],
        ])
      )
      for (const { legs, profit, qty } of locks) {
        let result = nothing
        for (const { ticker, side } of legs) {
          const rung = rungs.find(({ spec }) => spec.ticker === ticker)
          result = add(result, (rung && earnings(rung, side, qty)) ?? [])
          const key = `${side} ${ticker}`
          left.set(key, (left.get(key) ?? 0) - qty)
        }
        expect(profit).toBeGreaterThan(0)
        expect(qty).toBeGreaterThan(0)
        expect(profit).toBe(Math.min(...result) / qty)
      }
      expect(Math.min(...left.values())).toBeGreaterThanOrEqual(0)

      // Every way to buy YES, NO or nothing of each contract.
      let sets = [nothing]
      for (const rung of rungs) {
        const [yes, no] = [earnings(rung, "yes"), earnings(rung, "no")]
        sets = sets.flatMap((set) => [
          set,
          ...(yes ? [add(set, yes)] : []),
          ...(no ? [add(set, no)] : []),
        ])
      }
      const possible = sets.some((set) => Math.min(...set) > 0)
      expect(locks.length > 0).toBe(possible)
      if (possible) withLock++
    }
    // The check means something only if both answers came up often.
    expect(withLock).toBeGreaterThan(50)
    expect(withLock).toBeLessThan(200)
  })
})
