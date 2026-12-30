import { describe, expect, it } from "vitest"

import type { Rule } from "../rule"
import { ruleWith } from "../sim/testing"
import { createRandom } from "../testing/random"
import { MOST_DOLLARS } from "../units"
import { LADDER_ABOVE_98 } from "./ladder-above-98"
import { parseRule, ruleHash } from "./schema"

/** The fields that something is wrong with. */
function wrongWith(input: unknown): string[] {
  const parsed = parseRule(input)
  return parsed.ok ? [] : parsed.problems.map(({ field }) => field)
}

const WAIT = {
  kind: "wait",
  offset: 0,
  cancelAfter: 60,
  cancelOnMove: null,
} as const
const TAKE = { kind: "take", maxSlippage: 0 } as const
const EDGE = { kind: "edge", minEdge: 1, odds: "model" } as const

describe("parseRule", () => {
  it("returns a good rule as it is", () => {
    const rule = ruleWith({ exit: { stop: 9.9, after: 60 }, order: WAIT })
    expect(parseRule(rule)).toEqual({ ok: true, rule })
    // The way it comes back from a file or a link.
    expect(parseRule(JSON.parse(JSON.stringify(rule)))).toEqual({
      ok: true,
      rule,
    })
  })

  it("returns a Kelly size from before the cap as it is, and never half of each", () => {
    const old = { kind: "kelly", fraction: 0.25, maxDollars: 20 } as const
    const rule = ruleWith({ size: old })
    expect(parseRule(rule)).toEqual({ ok: true, rule })
    const mixed = { ...rule, size: { ...old, bankroll: 20, cap: 5 } }
    expect(wrongWith(mixed)).toEqual(["size"])
  })

  it.each([
    ["nothing", undefined],
    ["null", null],
    ["text", "rule"],
    ["a list", [ruleWith()]],
    ["an empty object", {}],
  ])("refuses %s", (_name, input) => {
    expect(parseRule(input).ok).toBe(false)
  })

  it.each<[field: string, change: object]>([
    ["version", { version: 2 }],
    ["market", { market: "other" }],
    ["entry.kind", { entry: { kind: "hunch" } }],
    ["entry.minEdge", { entry: { kind: "edge", minEdge: -1, odds: "model" } }],
    ["entry.odds", { entry: { kind: "edge", minEdge: 1, odds: "mine" } }],
    ["entry.maxEdge", { entry: { ...EDGE, maxEdge: 51 } }],
    ["entry.maxEdge", { entry: { ...EDGE, maxEdge: null } }],
    ["entry.maxEdge", { entry: { ...EDGE, minEdge: 1, maxEdge: 1 } }],
    ["entry.maxEdge", { entry: { ...EDGE, minEdge: 1, maxEdge: 0.5 } }],
    // The same hundredth of a cent for the engine.
    ["entry.maxEdge", { entry: { ...EDGE, minEdge: 1, maxEdge: 1.001 } }],
    ["entry", { entry: { kind: "always", side: "yes", maxEdge: 1 } }],
    ["entry.numbers", { entry: { ...EDGE, numbers: "weekly" } }],
    ["entry.numbers", { entry: { ...EDGE, numbers: null } }],
    // Only odds are worked out with numbers.
    ["entry", { entry: { kind: "always", side: "yes", numbers: "nightly" } }],
    // Only a turn can wait for the minute that ends with it.
    ["entry.waitsForMinute", { entry: { ...EDGE, waitsForMinute: true } }],
    [
      "entry.waitsForMinute",
      { every: 60, entry: { ...EDGE, waitsForMinute: false } },
    ],
    [
      "entry",
      {
        every: 60,
        entry: { kind: "always", side: "yes", waitsForMinute: true },
      },
    ],
    ["order.maxSlippage", { order: { kind: "take", maxSlippage: NaN } }],
    ["order.maxSlippage", { order: { kind: "take", maxSlippage: "1" } }],
    ["order.cancelAfter", { order: { ...WAIT, cancelAfter: 2 } }],
    ["order.upTo", { entry: EDGE, order: { ...TAKE, upTo: "price" } }],
    // Only the odds say how far a price may go, and then the cents of slippage say nothing.
    ["order.upTo", { order: { ...TAKE, upTo: "edge" } }],
    [
      "order.maxSlippage",
      { entry: EDGE, order: { kind: "take", maxSlippage: 2, upTo: "edge" } },
    ],
    ["order", { order: { ...WAIT, upTo: "edge" } }],
    ["order", { order: { ...WAIT, bidFirst: 5 } }],
    ["order.bidFirst", { every: 60, order: { ...TAKE, bidFirst: 0 } }],
    ["order.bidFirst", { every: 60, order: { ...TAKE, bidFirst: 2.5 } }],
    // A bid goes first in a turn, and what it leaves has to be bought before the next one.
    ["order.bidFirst", { order: { ...TAKE, bidFirst: 5 } }],
    ["order.bidFirst", { every: 60, order: { ...TAKE, bidFirst: 46 } }],
    ["order.bidFirst", { every: 30, order: { ...TAKE, bidFirst: 16 } }],
    // Where the first bid stands says nothing without one.
    ["order.bidAt", { order: { ...TAKE, bidAt: "below_offer" } }],
    ["order.bidAt", { every: 60, order: { ...TAKE, bidAt: "below_offer" } }],
    [
      "order.bidAt",
      { every: 60, order: { ...TAKE, bidFirst: 5, bidAt: "best_bid" } },
    ],
    ["order", { order: { ...WAIT, bidAt: "below_offer" } }],
    ["size.contracts", { size: { kind: "contracts", contracts: 1.5 } }],
    ["size.contracts", { size: { kind: "contracts", contracts: 0 } }],
    ["size.dollars", { size: { kind: "dollars", dollars: Infinity } }],
    ["size.fraction", { size: { kind: "kelly", fraction: 0, maxDollars: 10 } }],
    ["size.bankroll", { size: { kind: "kelly", fraction: 1, cap: null } }],
    ["size.cap", { size: { kind: "kelly", fraction: 1, bankroll: 10 } }],
    ["maxEntries", { maxEntries: 0 }],
    ["cooldown", { cooldown: -1 }],
    ["every", { every: null }],
    ["every", { every: 0 }],
    // A rule that buys in turns only buys, at once and a fixed number.
    ["every", { every: 60, order: WAIT }],
    ["every", { every: 60, size: { kind: "dollars", dollars: 5 } }],
    ["every", { every: 60, exit: { ...ruleWith().exit, target: 5 } }],
  ])("says that %s is wrong", (field, change) => {
    expect(wrongWith({ ...ruleWith(), ...change })).toEqual([field])
  })

  const always = { kind: "always", side: "yes" } as const
  const signal = (entry: object) => ({ entry })
  const filter = (filters: object) => ({
    filters: { ...ruleWith().filters, ...filters },
  })
  /** Bought for 0.1¢ to 99.9¢ on the hourly market, where every exit has room. */
  const leave = (exit: object, price = 99.5) => ({
    market: "above",
    entry: { kind: "leader", pick: "leader" },
    ...filter({
      price: { min: price, max: 99.9 },
      secondsLeft: { min: 3_599, max: 3_600 },
    }),
    exit: { ...ruleWith().exit, ...exit },
  })

  it.each<
    [
      field: string,
      /** Null when another field decides. */
      lowest: number | null,
      highest: number | null,
      step: number,
      change: (value: number) => object,
    ]
  >([
    [
      "entry.minEdge",
      0,
      50,
      0.1,
      (minEdge) => signal({ kind: "edge", minEdge, odds: "model" }),
    ],
    [
      "entry.move",
      0.1,
      90,
      0.1,
      (move) =>
        signal({ kind: "price_move", move, seconds: 5, stance: "fade" }),
    ],
    [
      "entry.bps",
      0.1,
      500,
      0.1,
      (bps) =>
        signal({ kind: "bitcoin_move", bps, seconds: 5, stance: "fade" }),
    ],
    [
      "entry.seconds",
      1,
      3_600,
      1,
      (seconds) =>
        signal({ kind: "bitcoin_move", bps: 5, seconds, stance: "fade" }),
    ],
    [
      "entry.sd",
      0,
      10,
      0.1,
      (sd) => signal({ kind: "last_window", sd, stance: "fade" }),
    ],
    [
      "entry.dollars",
      100,
      10_000_000,
      1,
      (dollars) =>
        signal({ kind: "big_orders", dollars, seconds: 5, stance: "fade" }),
    ],
    [
      "filters.secondsLeft.min",
      0,
      3_599,
      1,
      (min) => ({
        market: "above",
        ...filter({ secondsLeft: { min, max: 3_600 } }),
      }),
    ],
    [
      "filters.price.min",
      0.1,
      null,
      0.1,
      (min) => filter({ price: { min, max: 99.9 } }),
    ],
    [
      "filters.price.max",
      null,
      99.9,
      0.1,
      (max) => filter({ price: { min: 0.1, max } }),
    ],
    ["filters.maxSpread", 0.1, 100, 0.1, (maxSpread) => filter({ maxSpread })],
    [
      "filters.hours.from",
      0,
      23,
      1,
      (from) => filter({ hours: { from, to: 12 } }),
    ],
    ["filters.hours.to", 0, 23, 1, (to) => filter({ hours: { from: 12, to } })],
    [
      "order.maxSlippage",
      0,
      20,
      0.1,
      (maxSlippage) => ({ order: { kind: "take", maxSlippage } }),
    ],
    [
      "order.bidFirst",
      1,
      600,
      1,
      (bidFirst) => ({ every: 900, order: { ...TAKE, bidFirst } }),
    ],
    [
      "order.offset",
      -20,
      20,
      0.1,
      (offset) => ({ order: { ...WAIT, offset } }),
    ],
    [
      "order.cancelAfter",
      3,
      3_600,
      1,
      (cancelAfter) => ({ order: { ...WAIT, cancelAfter } }),
    ],
    [
      "order.cancelOnMove",
      0.1,
      500,
      0.1,
      (cancelOnMove) => ({ order: { ...WAIT, cancelOnMove } }),
    ],
    ["exit.target", 0.1, 99, 0.1, (target) => leave({ target }, 0.1)],
    ["exit.stop", 0.1, 99, 0.1, (stop) => leave({ stop })],
    ["exit.after", 1, 3_599, 1, (after) => leave({ after })],
    ["exit.beforeClose", 1, 3_598, 1, (beforeClose) => leave({ beforeClose })],
    [
      "size.contracts",
      1,
      MOST_DOLLARS,
      1,
      (contracts) => ({ size: { kind: "contracts", contracts } }),
    ],
    [
      "size.dollars",
      0.01,
      MOST_DOLLARS,
      0.01,
      (dollars) => ({ size: { kind: "dollars", dollars } }),
    ],
    [
      "size.fraction",
      0.0001,
      900_719_925_474,
      0.0001,
      (fraction) => ({ size: { kind: "kelly", fraction, maxDollars: 10 } }),
    ],
    [
      "size.bankroll",
      0.01,
      MOST_DOLLARS,
      0.01,
      (bankroll) => ({
        size: { kind: "kelly", fraction: 1, bankroll, cap: null },
      }),
    ],
    [
      "size.cap",
      0.01,
      MOST_DOLLARS,
      0.01,
      (cap) => ({ size: { kind: "kelly", fraction: 1, bankroll: 10, cap } }),
    ],
    [
      "size.maxDollars",
      0.01,
      MOST_DOLLARS,
      0.01,
      (maxDollars) => ({ size: { kind: "kelly", fraction: 1, maxDollars } }),
    ],
    [
      "maxEntries",
      1,
      Number.MAX_SAFE_INTEGER,
      1,
      (maxEntries) => ({ maxEntries }),
    ],
    ["cooldown", 0, 3_600, 1, (cooldown) => ({ cooldown })],
    ["every", 30, 900, 1, (every) => ({ every })],
  ])(
    "takes %s from %s to %s and no further",
    (field, lowest, highest, step, change) => {
      const wrong = (value: number): string[] =>
        wrongWith({ ...ruleWith({ entry: always }), ...change(value) })
      if (lowest !== null) {
        expect(wrong(lowest)).toEqual([])
        expect(wrong(lowest - step)).toContain(field)
      }
      if (highest !== null) {
        expect(wrong(highest)).toEqual([])
        expect(wrong(highest + step)).toContain(field)
      }
    }
  )

  it.each<Rule["size"]>([
    { kind: "contracts", contracts: 250_000 },
    { kind: "dollars", dollars: 1_000_000 },
    { kind: "kelly", fraction: 3, bankroll: 5_000_000, cap: 250_000 },
    { kind: "kelly", fraction: 0.005, bankroll: 100, cap: null },
    { kind: "kelly", fraction: 1.5, maxDollars: 20_000 },
  ])("takes the size that its owner wants: %o", (size) => {
    const rule = ruleWith({ size })
    expect(parseRule(rule)).toEqual({ ok: true, rule })
  })

  it("says what is wrong with a size: too little, or more than can be counted", () => {
    const says = (size: object): string[] => {
      const parsed = parseRule({ ...ruleWith(), size })
      return parsed.ok ? [] : parsed.problems.map(({ message }) => message)
    }
    const few = "Has to be a whole number of 1 or more."
    expect(says({ kind: "contracts", contracts: 0 })).toEqual([few])
    expect(says({ kind: "contracts", contracts: 2.5 })).toEqual([few])
    expect(says({ kind: "contracts", contracts: null })).toEqual([few])
    // The second is too large to be a whole number that is exact.
    for (const contracts of [10_000_000_000, 1e17])
      expect(says({ kind: "contracts", contracts })).toEqual([
        "Has to be 9,007,199,254 or less. More cannot be counted exactly.",
      ])
    expect(says({ kind: "dollars", dollars: 0 })).toEqual([
      "Has to be a number of 0.01 or more.",
    ])
    expect(says({ kind: "kelly", fraction: 0, maxDollars: 10 })).toEqual([
      "Has to be a number of 0.0001 or more.",
    ])
  })

  it("lets a rule buy as often in a contract as its owner wants", () => {
    const says = (maxEntries: number): string[] => {
      const parsed = parseRule(ruleWith({ maxEntries }))
      return parsed.ok ? [] : parsed.problems.map(({ message }) => message)
    }
    expect(says(120)).toEqual([])
    for (const few of [0, 1.5])
      expect(says(few)).toEqual(["Has to be a whole number of 1 or more."])
    for (const many of [2 ** 53, 1e17])
      expect(says(many)).toEqual([
        "Has to be 9,007,199,254,740,991 or less. More cannot be counted exactly.",
      ])
  })

  it("refuses fields it does not know, wherever they are", () => {
    const rule = ruleWith()
    expect(parseRule({ ...rule, stopLoss: 5 }).ok).toBe(false)
    const exit = { ...rule.exit, stopp: 5 }
    expect(wrongWith({ ...rule, exit })).toEqual(["exit"])
  })

  it.each<[field: string, why: string, rule: Rule]>([
    [
      "filters.secondsLeft.min",
      "the least time is above the most",
      ruleWith({ filters: { secondsLeft: { min: 300, max: 300 } } }),
    ],
    [
      "filters.secondsLeft.max",
      "a 15-minute market has no 16 minutes",
      ruleWith({ filters: { secondsLeft: { min: 0, max: 901 } } }),
    ],
    [
      "filters.price.min",
      "the lowest price is above the highest",
      ruleWith({ filters: { price: { min: 60, max: 40 } } }),
    ],
    [
      "filters.hours.to",
      "the day has no length",
      ruleWith({ filters: { hours: { from: 9, to: 9 } } }),
    ],
    [
      "order.kind",
      "quoting both sides needs waiting orders",
      ruleWith({ entry: { kind: "always", side: "both" } }),
    ],
    [
      "entry.kind",
      "the hourly markets have no window before",
      ruleWith({
        market: "above",
        entry: { kind: "last_window", sd: 1, stance: "fade" },
      }),
    ],
    [
      "entry.kind",
      "a rise of Bitcoin can be good or bad for a range",
      ruleWith({
        market: "range",
        entry: { kind: "bitcoin_move", bps: 5, seconds: 10, stance: "follow" },
      }),
    ],
    [
      "entry.seconds",
      "it cannot look back to before the open",
      ruleWith({
        entry: { kind: "price_move", move: 5, seconds: 800, stance: "follow" },
        filters: { secondsLeft: { min: 101, max: 900 } },
      }),
    ],
    [
      "exit.stop",
      "a contract for 10¢ cannot lose 10¢ and still be sold",
      ruleWith({ exit: { stop: 10 } }),
    ],
    [
      "exit.target",
      "no price is above a dollar",
      ruleWith({ exit: { target: 90 } }),
    ],
    [
      "exit.after",
      "the market is closed by then",
      ruleWith({ exit: { after: 900 } }),
    ],
    [
      "exit.beforeClose",
      "it could buy and have to sell at the same moment",
      ruleWith({
        filters: { secondsLeft: { min: 60, max: 300 } },
        exit: { beforeClose: 60 },
      }),
    ],
    [
      "exit.onReversal",
      "wanting one side always never turns around",
      ruleWith({ exit: { onReversal: true } }),
    ],
  ])("points at %s when %s", (field, _why, rule) => {
    expect(wrongWith(rule)).toEqual([field])
  })

  it("accepts what is just inside those borders", () => {
    const rules = [
      ruleWith({ filters: { secondsLeft: { min: 299, max: 300 } } }),
      ruleWith({ filters: { secondsLeft: { min: 0, max: 900 } } }),
      ruleWith({
        market: "above",
        filters: { secondsLeft: { min: 0, max: 3_600 } },
      }),
      ruleWith({ filters: { hours: { from: 22, to: 2 } } }),
      ruleWith({ entry: { kind: "always", side: "both" }, order: WAIT }),
      ruleWith({ entry: EDGE, order: { ...TAKE, upTo: "edge" } }),
      ruleWith({ entry: { ...EDGE, numbers: "nightly" } }),
      ruleWith({ entry: { ...EDGE, minEdge: 1, maxEdge: 1.01 } }),
      ruleWith({ entry: { ...EDGE, minEdge: 1, maxEdge: undefined } }),
      ruleWith({ every: 60, order: { ...TAKE, bidFirst: 45 } }),
      ruleWith({ every: 30, order: { ...TAKE, bidFirst: 15 } }),
      // Both together: the bid goes first, and what is left may cost up to the edge.
      ruleWith({
        every: 60,
        entry: EDGE,
        order: { ...TAKE, upTo: "edge", bidFirst: 5 },
      }),
      ruleWith({
        every: 60,
        order: { ...TAKE, bidFirst: 5, bidAt: "below_offer" },
      }),
      ruleWith({ every: 60, order: { kind: "take", maxSlippage: 10 } }),
      ruleWith({ exit: { stop: 9.9, target: 89.9, after: 899 } }),
      ruleWith({
        filters: { secondsLeft: { min: 60, max: 300 } },
        exit: { beforeClose: 59 },
      }),
    ]
    for (const rule of rules) expect(wrongWith(rule)).toEqual([])
  })

  it("says what to do about a bid that cannot go first", () => {
    const messages = (change: object): string[] => {
      const parsed = parseRule({ ...ruleWith(), ...change })
      return parsed.ok ? [] : parsed.problems.map(({ message }) => message)
    }
    expect(messages({ order: { ...TAKE, bidFirst: 5 } })).toEqual([
      "A rule can bid first only when it buys in turns. Say how often it buys, or leave this out.",
    ])
    expect(messages({ every: 60, order: { ...TAKE, bidFirst: 50 } })).toEqual([
      "The wait at the bid has to end 15 seconds before the next turn, so that what is left can still be bought. Here that is 45 seconds at most.",
    ])
    expect(
      messages({ every: 60, order: { ...TAKE, bidAt: "below_offer" } })
    ).toEqual([
      "This says where the first bid stands, and the rule sends none. Say for how many seconds it bids first, or leave this out.",
    ])
  })

  describe("a rule for the ladder of an hour", () => {
    const messages = (change: object): string[] => {
      const parsed = parseRule({ ...LADDER_ABOVE_98, ...change })
      return parsed.ok
        ? []
        : parsed.problems.map(({ field, message }) => `${field}: ${message}`)
    }

    it("is good when it buys in turns in the last quarter of the hour, by ktrader's own odds", () => {
      expect(parseRule(JSON.parse(JSON.stringify(LADDER_ABOVE_98)))).toEqual({
        ok: true,
        rule: LADDER_ABOVE_98,
      })
      const { filters } = LADDER_ABOVE_98
      expect(
        messages({
          filters: { ...filters, secondsLeft: { min: 0, max: 900 } },
          order: { ...TAKE, maxSlippage: 1 },
          maxEntries: 5,
        })
      ).toEqual([])
    })

    it("cannot begin before that quarter", () => {
      const secondsLeft = { min: 120, max: 901 }
      const filters = { ...LADDER_ABOVE_98.filters, secondsLeft }
      expect(messages({ filters })).toEqual([
        "filters.secondsLeft.max: A rule for all levels of an hour buys only in the last 900 seconds of the hour.",
      ])
    })

    it("needs ktrader's own odds to pick a level", () => {
      const why =
        "A rule for all levels of an hour picks the level by ktrader's own odds. Choose the signal that those odds beat the price."
      const order = { ...TAKE }
      expect(messages({ entry: { ...EDGE, odds: "blended" } })).toEqual([
        `entry.odds: ${why}`,
      ])
      expect(
        messages({ entry: { kind: "leader", pick: "leader" }, order })
      ).toEqual([`entry.kind: ${why}`])
    })

    it("has to buy in turns, at once, and until the result", () => {
      expect(messages({ every: undefined })).toEqual([
        "every: A rule for all levels of an hour buys in turns. Say how often it looks.",
      ])
      expect(messages({ order: { ...TAKE, bidFirst: 5 } })).toEqual([
        "order.bidFirst: A rule for all levels of an hour buys at once. Leave this out.",
      ])
      // What holds for every rule that buys in turns.
      const fields = (change: object) =>
        wrongWith({ ...LADDER_ABOVE_98, ...change })
      const { exit } = LADDER_ABOVE_98
      expect(fields({ order: WAIT })).toEqual(["every"])
      expect(fields({ exit: { ...exit, target: 0.5 } })).toEqual(["every"])
    })
  })

  it("lists everything that is wrong at once", () => {
    const rule = ruleWith({ exit: { stop: 50, target: 95, after: 900 } })
    expect(wrongWith(rule)).toEqual(["exit.stop", "exit.target", "exit.after"])
  })
})

describe("ruleHash", () => {
  /** The same rule with the keys of every object in reverse. */
  const reversed = (value: unknown): unknown =>
    value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .map(([key, inner]) => [key, reversed(inner)])
            .reverse()
        )
      : value

  it("does not depend on the order of the keys", () => {
    const rule = ruleWith()
    const other = reversed(rule) as Rule
    expect(JSON.stringify(other)).not.toBe(JSON.stringify(rule))
    expect(ruleHash(other)).toBe(ruleHash(rule))
  })

  it("stays the same, because the log of tries is kept", () => {
    expect(ruleHash(ruleWith())).toBe("1fa8c0175e61aa")
  })

  it("tells apart rules that differ in anything", () => {
    const random = createRandom(5)
    const some = (limit: number): number => Math.floor(random.uniform() * limit)
    const rules = Array.from({ length: 5_000 }, () =>
      ruleWith({
        entry: {
          kind: "leader",
          pick: random.uniform() < 0.5 ? "leader" : "trailer",
        },
        filters: { price: { min: some(500) / 10, max: 50 + some(400) / 10 } },
        exit: { target: some(100) / 10, stop: random.uniform() < 0.5 ? 1 : 2 },
        cooldown: some(3_600),
      })
    )
    const texts = new Set(rules.map((rule) => JSON.stringify(rule)))
    expect(new Set(rules.map(ruleHash)).size).toBe(texts.size)
  })
})
