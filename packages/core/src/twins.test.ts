import { describe, expect, it } from "vitest"
import type { ContractView, HourView, WindowView } from "./desk"
import type { MarketSpec } from "./market"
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
