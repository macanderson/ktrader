import { describe, expect, it } from "vitest"
import type { ContractView, HourView, WindowView } from "./desk"
import type { MarketSpec } from "./market"
import { modelOf } from "./pricing/volatility-coins"
import { WHOLE_CENTS } from "./ticks"
import { findTwins } from "./twins"

const NOW = 1_800_000_000_000
const CLOSE = NOW + 600_000

function contract(
  kind: "updown" | "above",
  floorStrike: number | null,
  bid: number | null,
  ask: number | null,
  changes: Partial<MarketSpec> = {},
  ts = NOW
): ContractView {
  const spec: MarketSpec = {
    ticker: `${kind}-${floorStrike}`,
    eventTicker: kind,
    seriesTicker: kind,
    kind,
    title: "",
    label: "",
    openTs: CLOSE - 900_000,
    closeTs: CLOSE,
    floorStrike,
    capStrike: null,
    floorInclusive: kind === "updown",
    bands: WHOLE_CENTS,
    fees: { kind: "quadratic", multiplier: 1 },
    shard: 2,
    status: "open",
    result: null,
    settledAt: null,
    ...changes,
  }
  const quote = {
    ticker: spec.ticker,
    ts,
    bid,
    bidQty: 100,
    ask,
    askQty: 100,
    last: null,
  }
  return {
    spec,
    quote,
    fair: null,
    score: {
      ticker: spec.ticker,
      ts,
      model: null,
      market: null,
      blended: null,
      modelWeight: 0,
      edgeYes: null,
      edgeNo: null,
      verdict: { kind: "wait", reason: "unproven" },
    },
    plan: null,
  }
}

const window = (view: ContractView): WindowView => ({
  ...view,
  path: [],
  settling: null,
  book: null,
  flow: null,
  flowFrom: null,
  flowState: "unknown",
})

const hour = (...above: ContractView[]): HourView[] => [
  {
    eventTicker: "above",
    closeTs: CLOSE,
    above,
    ranges: [],
    buckets: [],
    locks: [],
  },
]

const LADDER = [
  contract("above", 50_100, 3_900, 4_100),
  contract("above", 50_000, 6_900, 7_100),
  contract("above", 49_900, 8_900, 9_100),
]

describe("findTwins", () => {
  it("names the cheaper market for each side when the strikes are equal", () => {
    // The window asks 68¢ where the ladder asks 71¢, and bids 66¢ where the ladder bids 69¢.
    const up = window(contract("updown", 50_000, 6_600, 6_800))
    const twins = findTwins(up, hour(...LADDER), NOW)
    expect(twins.map((t) => [t.side, t.cheap.kind, t.dear.kind])).toEqual([
      ["yes", "updown", "above"],
      ["no", "above", "updown"],
    ])
    // 3¢ of price, less the difference between the fees at 71¢ (1.4413¢) and 68¢ (1.5232¢).
    expect(twins[0]?.saves).toBeCloseTo(300 + 144.13 - 152.32, 1)
    // NO costs 34¢ in the window and 31¢ on the ladder; fees 1.5708¢ and 1.4973¢.
    expect(twins[1]?.saves).toBeCloseTo(300 + 157.08 - 149.73, 1)
  })

  it("does not call a strike a bargain that is simply harder to reach", () => {
    // The ladder says 70% at $50,000, 40% at $50,100 and 90% at $49,900. On the bell curve
    // between them that is 67.24% at $50,010 and 72.58% at $49,990.
    for (const [strike, bid, ask] of [
      [50_010, 6_624, 6_824],
      [49_990, 7_158, 7_358],
    ] as const) {
      const up = window(contract("updown", strike, bid, ask))
      expect(findTwins(up, hour(...LADDER), NOW)).toEqual([])
      const cheaper = window(contract("updown", strike, bid - 200, ask - 200))
      const [yes] = findTwins(cheaper, hour(...LADDER), NOW)
      expect(yes?.cheap.kind).toBe("updown")
      // 2¢ of price, give or take a tenth of a cent of fees.
      expect(yes?.saves).toBeGreaterThan(180)
      expect(yes?.saves).toBeLessThan(210)
    }
  })

  it("stays silent when the bets differ or a price is missing, old or on hold", () => {
    const cheap = contract("updown", 50_000, 6_600, 6_800)
    const none = (w: ContractView | null, h = hour(...LADDER)) =>
      expect(findTwins(w && window(w), h, NOW)).toEqual([])
    none(null)
    none(cheap, [])
    none(contract("updown", null, 6_600, 6_800))
    none(contract("updown", 50_050, 6_600, 6_800))
    none(contract("updown", 50_000, 6_600, 6_800, { closeTs: CLOSE + 1 }))
    none(contract("updown", 50_000, 6_600, 6_800, { status: "paused" }))
    none(contract("updown", 50_000, 6_600, 6_800, {}, NOW - 5_001))
    none(cheap, hour(LADDER[1] as ContractView))
  })

  it("leaves out a side nobody is selling", () => {
    const up = window(contract("updown", 50_000, null, 6_800))
    const twins = findTwins(up, hour(...LADDER), NOW)
    expect(twins.map((t) => t.side)).toEqual(["yes"])
  })
})

describe("the same bet on another coin", () => {
  /** The same contract on another coin. */
  const on = (coin: string, view: ContractView): ContractView => {
    const spec = { ...view.spec, coin }
    return { ...view, spec }
  }
  const ladder = (step: number, middle: number) => [
    contract("above", middle + step, 3_900, 4_100),
    contract("above", middle, 6_900, 7_100),
    contract("above", middle - step, 8_900, 9_100),
  ]
  /** Whether a window whose strike is `gap` dollars above a level is called the same bet as that level. */
  const same = (coin: string, middle: number, step: number, gap: number) => {
    const up = contract("updown", middle + gap, 6_000, 6_200)
    const twins = findTwins(
      window(on(coin, up)),
      hour(...ladder(step, middle)),
      NOW
    )
    return twins.length > 0
  }

  it("is as far apart as the coin's own numbers allow", () => {
    const ether = modelOf("ETH")?.twinGap ?? Number.NaN
    expect(ether).toBeGreaterThan(0.1)
    expect(ether).toBeLessThan(2)
    expect(same("ETH", 2_300, 10, ether * 0.9)).toBe(true)
    expect(same("ETH", 2_300, 10, ether * 1.1)).toBe(false)
    // For Bitcoin both are a few cents next to its 15 dollars.
    expect(same("BTC", 2_300, 10, ether * 1.1)).toBe(true)

    const xrp = modelOf("XRP")?.twinGap ?? Number.NaN
    expect(xrp).toBeLessThan(0.001)
    expect(same("XRP", 1.27, 0.01, xrp * 0.9)).toBe(true)
    expect(same("XRP", 1.27, 0.01, xrp * 1.1)).toBe(false)
  })

  it("keeps Bitcoin's 15 dollars, named or not", () => {
    for (const coin of [undefined, "BTC"]) {
      const view = (gap: number) => {
        const up = contract("updown", 50_000 + gap, 6_000, 6_200)
        return window(coin ? on(coin, up) : up)
      }
      expect(findTwins(view(15), hour(...LADDER), NOW).length).toBeGreaterThan(
        0
      )
      expect(findTwins(view(15.01), hour(...LADDER), NOW)).toEqual([])
    }
  })

  it("is never found for a coin without numbers", () => {
    expect(same("NOPE", 50_000, 100, 0)).toBe(false)
    expect(same("BTC", 50_000, 100, 0)).toBe(true)
  })
})
