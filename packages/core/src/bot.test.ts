import { describe, expect, it } from "vitest"

import {
  behaviourChecksum,
  BOT_SILENT_MS,
  type BotControl,
  type BotTurn,
  canonicalJson,
  checksumLike,
  DEFAULT_LIMITS,
  defaultPlan,
  isBotSilent,
  knowsMoney,
  knowsOpenEnds,
  ladderProbes,
  moneyOf,
  needsTenths,
  permission,
  planFor,
  planProblem,
  probeAnswers,
  ruleChecksum,
  ruleProbes,
  SIGNAL_GENESIS,
  type SignalEntry,
  type SignalLine,
  signalCosts,
  signalText,
  stopDistances,
  TENTHS,
  tenthsChecksum,
  TURNS_TOLD,
  withTurn,
} from "./bot"
import { DEFAULT_MONEY } from "./money"
import { WAITING_AT_TARGET } from "./orders"
import { drawdown, openAccount, pnlOnDay, totalPnl } from "./risk/account"
import { lossStop } from "./risk/limits"
import type { Rule } from "./rule"
import { ABOVE_98 } from "./rules/above-98"
import { FAVORITES_PAY_MORE } from "./rules/favorites"
import { LADDER_ABOVE_98 } from "./rules/ladder-above-98"
import { EVERY_MINUTE, LEARNED_ODDS } from "./rules/learned-odds"
import { SAMPLE_RULES } from "./testing/sample-rules"
import { market, ruleWith } from "./sim/testing"
import { emptyTurn } from "./sim/turn-reading"
import { newYorkDay } from "./time"
import { CONTRACT } from "./units"

const NOW = Date.UTC(2026, 11, 28, 15)
const HOUR = 3_600_000
/** One purchase a window, which may trade anywhere. */
const RULE = LEARNED_ODDS
const plain = (rule: Rule = RULE): BotControl["plan"] => ({
  kind: "rule",
  rule,
  counted: false,
  checksum: null,
})

const control = (changes: Partial<BotControl> = {}): BotControl => ({
  revision: 1,
  updatedTs: NOW - 60_000,
  enabled: true,
  mode: "paper",
  plan: plain(),
  limits: DEFAULT_LIMITS,
  money: null,
  armedTs: NOW - 60_000,
  armedUntil: NOW + HOUR,
  flattenOnStop: false,
  clearedOrders: [],
  ...changes,
})

const frozen = (rule: Rule = RULE): BotControl["plan"] => ({
  kind: "rule",
  rule,
  counted: true,
  checksum: ruleChecksum(rule),
})

const DEMO = { allowDemo: true }
const KALSHI = { allowDemo: false }

describe("the permission to trade", () => {
  it("is given on paper when the bot is on, has a rule and a fresh arm", () => {
    expect(permission(control(), KALSHI, 0, NOW)).toEqual({ ok: true })
  })

  it("is refused when the bot is off or has no strategy", () => {
    for (const changes of [
      { enabled: false },
      { plan: null },
    ] satisfies Partial<BotControl>[]) {
      const answer = permission(control(changes), DEMO, 0, NOW)
      expect(answer).toMatchObject({ ok: false, stop: "stopped_by_owner" })
    }
  })

  it("is given for real money with nothing more than for paper", () => {
    const live = control({ mode: "live" })
    expect(permission(live, KALSHI, 0, NOW)).toEqual({ ok: true })
    expect(permission({ ...live, plan: frozen() }, KALSHI, 0, NOW)).toEqual({
      ok: true,
    })
  })

  it("lasts as long as the owner says, also until they stop the bot", () => {
    const armedTs = NOW - 400 * 24 * HOUR
    for (const mode of ["paper", "live"] as const)
      for (const armedUntil of [null, NOW + 400 * 24 * HOUR])
        expect(
          permission(control({ mode, armedTs, armedUntil }), KALSHI, 0, NOW)
        ).toEqual({ ok: true })
  })

  it("is refused without a fresh arm, wherever the bot trades", () => {
    for (const mode of ["paper", "live"] as const)
      for (const stale of [
        // Never armed.
        { armedTs: 0, armedUntil: 0 },
        // Ran out a second ago.
        { armedUntil: NOW - 1_000 },
        // Runs out this very moment.
        { armedUntil: NOW },
        // Dated ahead of the clock.
        { armedTs: NOW + HOUR, armedUntil: NOW + 2 * HOUR },
        { armedTs: NOW + HOUR, armedUntil: null },
        { armedTs: NaN },
        { armedUntil: NaN },
      ]) {
        const answer = permission(control({ mode, ...stale }), KALSHI, 0, NOW)
        expect(answer, JSON.stringify(stale)).toMatchObject({
          ok: false,
          stop: "expired",
        })
      }
  })

  it("is refused for the demo exchange without its switch", () => {
    const demo = control({ mode: "demo" })
    expect(permission(demo, DEMO, 0, NOW)).toEqual({ ok: true })
    expect(permission(demo, KALSHI, 0, NOW)).toMatchObject({
      ok: false,
      stop: "stopped_by_owner",
    })
  })

  it("asks a rule that buys in turns for what any rule needs, wherever it trades", () => {
    const rule = EVERY_MINUTE
    for (const plan of [plain(rule), frozen(rule)])
      for (const mode of ["paper", "demo", "live"] as const)
        expect(permission(control({ mode, plan }), DEMO, 0, NOW)).toEqual({
          ok: true,
        })
  })

  it("does not take a run up again with the arm it ended under", () => {
    const armed = control({ armedTs: NOW - 10 * 60_000 })
    // The run ended after that arm: by a stop, by a loss, by anything.
    const ended = NOW - 5 * 60_000
    expect(permission(armed, DEMO, ended, NOW)).toEqual({
      ok: false,
      stop: null,
      reason: "The last run has ended. Start the bot again for a new one.",
    })
    // Ended at the very moment of the arm: still not newer.
    expect(permission(armed, DEMO, armed.armedTs, NOW).ok).toBe(false)
    const again = control({ armedTs: ended + 1 })
    expect(permission(again, DEMO, ended, NOW)).toEqual({ ok: true })
  })
})

describe("the rule on duty", () => {
  it("buys the favorites in every minute, with room for a price that has moved, in a run that does not count", () => {
    expect(defaultPlan()).toEqual(plain(FAVORITES_PAY_MORE))
    expect(FAVORITES_PAY_MORE).toEqual({
      ...EVERY_MINUTE,
      filters: { ...EVERY_MINUTE.filters, price: { min: 70, max: 98 } },
      order: { kind: "take", maxSlippage: 10 },
    })
    expect(EVERY_MINUTE).toEqual({ ...RULE, every: 60, maxEntries: 13 })
  })
})

describe("the money settings", () => {
  it("size the trades on paper and with real money", () => {
    const money = DEFAULT_MONEY
    for (const mode of ["paper", "live"] as const) {
      expect(moneyOf(control({ mode, money }))).toBe(money)
      expect(moneyOf(control({ mode, money, plan: null }))).toBe(money)
      expect(moneyOf(control({ mode }))).toBeNull()
    }
  })

  it.each([
    [{ mode: "live", plan: frozen() }],
    [{ mode: "demo", plan: plain() }],
    [{ plan: frozen() }],
  ] satisfies [Partial<BotControl>][])(
    "leave the size in the rule alone for %j",
    (changes) => {
      expect(moneyOf(control({ money: DEFAULT_MONEY, ...changes }))).toBeNull()
    }
  )

  it("are only written for a bot that knows them", () => {
    expect(knowsMoney(null)).toBe(true)
    expect(knowsMoney({})).toBe(false)
    expect(knowsMoney({ money: null })).toBe(true)
  })
})

describe("limits that are not set and a permission without an end", () => {
  it("are only written for a bot that knows them", () => {
    expect(knowsOpenEnds(null)).toBe(true)
    expect(knowsOpenEnds({})).toBe(false)
    expect(knowsOpenEnds({ openEnds: true })).toBe(true)
  })
})

describe("the checksum of a rule", () => {
  it("is the same however the rule's parts are ordered", () => {
    const backwards = JSON.parse(
      JSON.stringify(RULE, Object.keys(flat(RULE)).reverse())
    ) as Rule
    expect(Object.keys(backwards)).not.toEqual(Object.keys(RULE))
    expect(ruleChecksum(backwards)).toBe(ruleChecksum(RULE))
  })

  it("changes with every setting of the rule", () => {
    const { filters, entry, order, exit } = RULE
    const changed: Rule[] = [
      { ...RULE, cooldown: RULE.cooldown + 1 },
      { ...RULE, maxEntries: RULE.maxEntries + 1 },
      { ...RULE, filters: { ...filters, maxSpread: filters.maxSpread + 1 } },
      { ...RULE, filters: { ...filters, skipNews: !filters.skipNews } },
      {
        ...RULE,
        filters: { ...filters, price: { ...filters.price, min: 3 } },
      },
      { ...RULE, exit: { ...exit, beforeClose: 60 } },
      { ...RULE, size: { kind: "contracts", contracts: 2 } },
      { ...RULE, order: { ...order, kind: "take", maxSlippage: 1 } },
      ...(entry.kind === "edge"
        ? [{ ...RULE, entry: { ...entry, minEdge: entry.minEdge + 0.5 } }]
        : []),
    ]
    expect(changed.length).toBe(9)
    const sums = new Set([RULE, ...changed].map(ruleChecksum))
    expect(sums.size).toBe(10)
  })

  it("is different for every sample rule", () => {
    const sums = new Set(SAMPLE_RULES.map(({ rule }) => ruleChecksum(rule)))
    expect(sums.size).toBe(SAMPLE_RULES.length)
  })

  it("is made of markets on which the rule both acts and waits", () => {
    const answers = probeAnswers(RULE)
    const acted = answers.filter(([fresh]) => JSON.stringify(fresh) !== "[]")
    expect(answers.length).toBe(240)
    expect(acted.length).toBeGreaterThan(40)
    expect(answers.length - acted.length).toBeGreaterThan(40)
    // Both sides are bought, and no two markets are the same.
    const texts = acted.map(([fresh]) => JSON.stringify(fresh))
    expect(texts.some((text) => text.includes('"book":"bid"'))).toBe(true)
    expect(texts.some((text) => text.includes('"book":"ask"'))).toBe(true)
    const different = new Set(answers.map((answer) => JSON.stringify(answer)))
    expect(different.size).toBeGreaterThan(230)
  })

  /*
   * The rule on duty, as this code trades it. This line fails when the rule's
   * settings change, and also when the rule engine or the blending of odds
   * starts to decide differently with the same settings. Change it only when
   * that is what you meant to do: a run that counts has to start over then.
   */
  it("of the learned-odds rule is the one that was frozen", () => {
    expect(ruleChecksum(RULE)).toBe("r1-1b6d588ca912fe0f84f8644cd82d")
  })

  /* The same for the rule that buys in every minute, and for the rule on duty, which is built on it. */
  it("of the rule that buys in every minute is the one that was frozen", () => {
    expect(ruleChecksum(EVERY_MINUTE)).toBe("r1-0847eec978deb71d3b1611a67156")
  })

  it("of the rule on duty is the one that was frozen", () => {
    expect(ruleChecksum(FAVORITES_PAY_MORE)).toBe(
      "r1-0b68526461b4561c1ede7fa41766"
    )
  })

  it("is made at the turns of a rule that buys in turns, where it acts", () => {
    const answers = probeAnswers(EVERY_MINUTE)
    const buys = (one: unknown): boolean => JSON.stringify(one) !== "[]"
    expect(answers.filter(([fresh]) => buys(fresh)).length).toBeGreaterThan(40)
    // It also buys while it holds something, and again one turn later.
    expect(answers.filter(([, held]) => buys(held)).length).toBeGreaterThan(40)
    expect(
      answers.filter(([, held, later]) => buys(held) && buys(later)).length
    ).toBeGreaterThan(20)
  })

  it("lets no plan pass that needs a newer engine than the code that would trade it", () => {
    const bidsFirst = ruleWith({
      every: 60,
      order: { kind: "take", maxSlippage: 10, bidFirst: 5 },
    })
    expect(planProblem(planFor(bidsFirst))).toBe(null)
    expect(planProblem(planFor(bidsFirst), 3)).toBe(null)
    expect(planProblem(planFor(bidsFirst), 2)).toBe(
      "This strategy needs engine 3, and this version has engine 2. Update the bot first."
    )
    // The engine that every rule could always be traded with.
    expect(planProblem(planFor(EVERY_MINUTE), 1)).toBe(null)
    // A size that the engines before the fourth cannot read.
    const larger = ruleWith({ size: { kind: "dollars", dollars: 20_000 } })
    expect(planProblem(planFor(larger))).toBe(null)
    expect(planProblem(planFor(larger), 3)).toBe(
      "This strategy needs engine 4, and this version has engine 3. Update the bot first."
    )
    // Odds from the numbers that are learned each night need the fifth engine.
    const nightly: Rule = {
      ...LEARNED_ODDS,
      entry: { kind: "edge", minEdge: 1, odds: "model", numbers: "nightly" },
    }
    expect(planProblem(planFor(nightly))).toBe(null)
    expect(planProblem(planFor(nightly), 5)).toBe(null)
    expect(planProblem(planFor(nightly), 4)).toBe(
      "This strategy needs engine 5, and this version has engine 4. Update the bot first."
    )
    expect(planProblem(planFor(LADDER_ABOVE_98))).toBe(null)
    expect(planProblem(planFor(LADDER_ABOVE_98), 6)).toBe(null)
    expect(planProblem(planFor(LADDER_ABOVE_98), 5)).toBe(
      "This strategy needs engine 6, and this version has engine 5. Update the bot first."
    )
    // One strategy of several is enough.
    const legs = [
      { id: "a", rule: EVERY_MINUTE, markets: [{ series: "A", share: 1 }] },
      { id: "b", rule: bidsFirst, markets: [{ series: "B", share: 1 }] },
    ]
    expect(planProblem({ kind: "set", legs }, 2)).toContain("needs engine 3")
  })

  it("lets a counted plan pass only with the checksum of its own rule", () => {
    expect(planProblem(defaultPlan())).toBe(null)
    expect(planProblem(frozen())).toBe(null)
    expect(planProblem(null)).toBe("No strategy is chosen.")
    const other = { ...RULE, cooldown: RULE.cooldown + 1 }
    for (const wrong of [
      { kind: "rule", rule: RULE, counted: true, checksum: null },
      { kind: "rule", rule: RULE, counted: true, checksum: "" },
      {
        kind: "rule",
        rule: RULE,
        counted: true,
        checksum: ruleChecksum(other),
      },
      // The plan was frozen, then the rule in it was changed.
      {
        kind: "rule",
        rule: other,
        counted: true,
        checksum: ruleChecksum(RULE),
      },
    ] satisfies BotControl["plan"][])
      expect(planProblem(wrong)).toContain(
        "A run that counts needs the same rule."
      )
  })
})

describe("the checksum on markets made for the rule", () => {
  /** How many of the markets make a rule buy when it holds nothing. */
  const entries = (answers: unknown[][]): number =>
    answers.filter(([fresh]) => JSON.stringify(fresh) !== "[]").length

  it("starts with r2-, and is the same however the rule's parts are ordered", () => {
    expect(behaviourChecksum(RULE)).toMatch(/^r2-[0-9a-f]{28}$/)
    const backwards = JSON.parse(
      JSON.stringify(RULE, Object.keys(flat(RULE)).reverse())
    ) as Rule
    expect(behaviourChecksum(backwards)).toBe(behaviourChecksum(RULE))
    const sums = new Set(
      SAMPLE_RULES.map(({ rule }) => behaviourChecksum(rule))
    )
    expect(sums.size).toBe(SAMPLE_RULES.length)
  })

  it("is made in the way of the name that was frozen", () => {
    expect(checksumLike(ruleChecksum(RULE), RULE)).toBe(ruleChecksum(RULE))
    expect(checksumLike(behaviourChecksum(RULE), RULE)).toBe(
      behaviourChecksum(RULE)
    )
    const plan = (checksum: string): BotControl["plan"] => ({
      kind: "rule",
      rule: RULE,
      counted: true,
      checksum,
    })
    expect(planProblem(plan(behaviourChecksum(RULE)))).toBe(null)
    const other = { ...RULE, cooldown: RULE.cooldown + 1 }
    expect(planProblem(plan(behaviourChecksum(other)))).toContain(
      `This bot would trade it as ${behaviourChecksum(RULE)}.`
    )
  })

  it.each(
    [{ id: "every-minute", rule: EVERY_MINUTE }, ...SAMPLE_RULES].map(
      ({ id, rule }) => [id, rule] as const
    )
  )("makes the rule %s both act and wait", (_id, rule) => {
    const answers = ruleProbes(rule)
    expect(answers.length).toBe(240)
    expect(entries(answers)).toBeGreaterThan(10)
    expect(answers.length - entries(answers)).toBeGreaterThan(10)
  })

  it.each<[string, Rule]>([
    [
      "trades in the afternoon only",
      ruleWith({ filters: { hours: { from: 14, to: 16 } } }),
    ],
    [
      "trades overnight only",
      ruleWith({ filters: { hours: { from: 22, to: 3 } } }),
    ],
    [
      "buys an hourly contract early on",
      ruleWith({
        market: "above",
        filters: { secondsLeft: { min: 1_800, max: 3_000 } },
      }),
    ],
  ])("makes a rule act that %s, which the older markets do not", (_n, rule) => {
    expect(entries(probeAnswers(rule))).toBe(0)
    expect(entries(ruleProbes(rule))).toBeGreaterThan(40)
  })

  it("sees what the rule does about its orders that wait and about what it holds", () => {
    const rule = ruleWith({
      entry: { kind: "edge", minEdge: 2, odds: "model" },
      order: { kind: "wait", offset: 1, cancelAfter: 120, cancelOnMove: 5 },
      filters: { skipNews: true },
      exit: {
        target: 5,
        stop: 5,
        after: 60,
        beforeClose: 30,
        onReversal: true,
      },
    })
    const waits = JSON.stringify(ruleProbes(rule))
    for (const reason of [
      "The odds beat the price.",
      "It has waited long enough.",
      "News is due.",
      "Bitcoin moved against it.",
      "Nobody can say how Bitcoin moves.",
      "The signal turned around.",
      "The odds are not known.",
      "The odds no longer beat its price.",
      "It is left over from a finished trade.",
      "It does not match what is held.",
      "The target is reached.",
      "Waiting at the profit target.",
      "The stop is reached.",
      "The holding time is over.",
      "The close is near.",
    ])
      expect(waits, reason).toContain(reason)
    // The older markets have no orders in them.
    expect(JSON.stringify(probeAnswers(rule))).not.toContain("long enough")
    expect(JSON.stringify(ruleProbes(ruleWith()))).toContain(
      "It did not trade at once."
    )
  })
})

describe("the checksum of a rule whose prices lie between the whole cents of the older markets", () => {
  /** Two rules of an owner's own, with the names that the code before `tenthsChecksum` gave them. */
  const own: [string, Rule, r1: string, r2: string][] = [
    [
      "98.5 to 99.5 cents",
      ruleWith({
        entry: { kind: "edge", minEdge: 0.5, odds: "blended" },
        filters: { price: { min: 98.5, max: 99.5 } },
        every: 60,
      }),
      "r1-17015ccc0a759813b6efa2d84a64",
      "r2-01e181d2e1c9da18834909e8676b",
    ],
    [
      "0.5 to 1.5 cents",
      ruleWith({
        entry: { kind: "leader", pick: "trailer" },
        filters: { price: { min: 0.5, max: 1.5 } },
      }),
      "r1-04de6215cc9ae5116be4125f1ffa",
      "r2-1b4ffcd77af12f04c81702435176",
    ],
  ]
  const acted = (answers: unknown[][]): unknown[][] =>
    answers.filter(([fresh]) => JSON.stringify(fresh) !== "[]")

  it.each(own)(
    "leaves the two older names of %s as they were, for the runs that froze them",
    (_band, rule, r1, r2) => {
      expect([ruleChecksum(rule), behaviourChecksum(rule)]).toEqual([r1, r2])
      for (const name of [r1, r2]) expect(checksumLike(name, rule)).toBe(name)
      expect(needsTenths(rule)).toBe(true)
    }
  )

  it.each(own)("makes a rule for %s order, which they never do", (_b, rule) => {
    expect(acted(probeAnswers(rule))).toEqual([])
    expect(acted(ruleProbes(rule))).toEqual([])
    const answers = ruleProbes(rule, undefined, TENTHS)
    expect(acted(answers).length).toBeGreaterThan(40)
    expect(answers.length - acted(answers).length).toBeGreaterThan(40)
    const text = JSON.stringify(acted(answers))
    expect(text).toContain('"book":"bid"')
    expect(text).toContain('"book":"ask"')
  })

  it.each(own)(
    "notices another way to trade %s, which they do not",
    (_b, rule) => {
      const twice = () => 2 * CONTRACT
      const isNoticed = (name: string): boolean =>
        checksumLike(name, rule, twice) !== name
      expect(isNoticed(ruleChecksum(rule))).toBe(false)
      expect(isNoticed(behaviourChecksum(rule))).toBe(false)
      expect(tenthsChecksum(rule)).toMatch(/^r3-[0-9a-f]{28}$/)
      expect(isNoticed(tenthsChecksum(rule))).toBe(true)
    }
  )

  it.each<[min: number, max: number, needs: boolean]>([
    [1, 99, false],
    [97.5, 99.8, false],
    [98, 99.9, false],
    [98.1, 98.9, true],
    [99, 99.9, true],
    [0.1, 2, false],
    [0.1, 1.9, true],
  ])("is asked for from %s to %s cents: %s", (min, max, needs) => {
    expect(needsTenths(ruleWith({ filters: { price: { min, max } } }))).toBe(
      needs
    )
  })
})

describe("the checksum of a rule for the ladder of an hour", () => {
  const probes = ladderProbes(LADDER_ABOVE_98) as [string, unknown[]][]
  const bought = probes.filter(([, intents]) => intents.length > 0)

  it("rests on markets on which each of the four strikes is the best one at times, and on some without any", () => {
    const times = (strike: number) =>
      bought.filter(([ticker]) => ticker.endsWith(`-${strike}`)).length
    for (const strike of [0, 1, 2, 3]) expect(times(strike)).toBeGreaterThan(20)
    expect(probes.length - bought.length).toBeGreaterThan(40)
    const text = JSON.stringify(bought)
    expect(text).toContain('"book":"bid"')
    expect(text).toContain('"book":"ask"')
  })

  it("covers the choice in every kind of name, and in no name of another rule", () => {
    const twice = () => 2 * CONTRACT
    // Two of these names are made on whole cents, on which this rule never orders. The ladder shows the change to them.
    for (const kind of ["r1-", "r2-", "r3-"])
      expect(checksumLike(kind, LADDER_ABOVE_98, twice)).not.toBe(
        checksumLike(kind, LADDER_ABOVE_98)
      )
    for (const kind of ["r1-", "r2-"])
      expect(checksumLike(kind, ABOVE_98, twice)).toBe(
        checksumLike(kind, ABOVE_98)
      )
  })
})

function flat(value: unknown, into: Record<string, true> = {}) {
  if (typeof value === "object" && value !== null)
    for (const [key, inner] of Object.entries(value)) {
      into[key] = true
      flat(inner, into)
    }
  return into
}

describe("the text a hash is made of", () => {
  it("does not depend on the order of keys, and does on everything else", () => {
    expect(canonicalJson({ b: 1, a: [{ d: null, c: "x" }] })).toBe(
      '{"a":[{"c":"x","d":null}],"b":1}'
    )
    const line: SignalLine = {
      kind: "stop",
      ts: NOW,
      runId: "run-1",
      reason: "expired",
      note: "",
    }
    const text = signalText(3, SIGNAL_GENESIS, line)
    expect(text).toBe(
      `3\n${SIGNAL_GENESIS}\n{"kind":"stop","note":"","reason":"expired","runId":"run-1","ts":${NOW}}`
    )
    expect(signalText(4, SIGNAL_GENESIS, line)).not.toBe(text)
    expect(signalText(3, "1".repeat(64), line)).not.toBe(text)
    expect(signalText(3, SIGNAL_GENESIS, { ...line, ts: NOW + 1 })).not.toBe(
      text
    )
  })
})

describe("what a signal cost", () => {
  const entry = (seq: number, line: SignalLine): SignalEntry => ({
    seq,
    prev: SIGNAL_GENESIS,
    hash: SIGNAL_GENESIS,
    line,
  })
  const signal = (
    side: "yes" | "no",
    clientId: string | null
  ): Extract<SignalLine, { kind: "signal" }> => ({
    kind: "signal",
    ts: NOW,
    runId: "run-1",
    ticker: "TEST-1",
    closeTs: NOW + 600_000,
    side,
    reason: "An edge.",
    quote: { ts: NOW - 200, bid: 4_000, bidQty: 500, ask: 4_300, askQty: 700 },
    book: null,
    model: 0.5,
    blended: 0.48,
    index: 50_000,
    order: clientId
      ? { clientId, book: "bid", price: 4_300, qty: 300, expiresTs: null }
      : null,
    refused: clientId ? null : "Too close to the close.",
  })
  const fill = (
    seq: number,
    price: number,
    qty: number,
    fee: number
  ): SignalLine => ({
    kind: "fill",
    ts: NOW + 300,
    signal: seq,
    clientId: "a",
    price,
    qty,
    fee,
    maker: false,
    fillTs: NOW + 250,
  })
  const quote = (
    seq: number,
    afterMs: 60_000 | 180_000 | 300_000,
    bid: number | null,
    ask: number | null
  ): SignalLine => ({
    kind: "quote",
    ts: NOW + afterMs,
    signal: seq,
    ticker: "TEST-1",
    afterMs,
    quote: { ts: NOW + afterMs, bid, bidQty: 100, ask, askQty: 100 },
    why: null,
  })

  it("is the price 3 minutes later against the price paid, fee included", () => {
    const [cost] = signalCosts([
      entry(1, signal("yes", "a")),
      // Two contracts at 43 cents and one at 44, with 2 cents of fees on each.
      // A price times a quantity is cash: 1/10,000 dollar times 1/100 contract.
      entry(2, fill(1, 4_300, 200, 200 * 200)),
      entry(3, fill(1, 4_400, 100, 200 * 100)),
      entry(4, quote(1, 60_000, 4_400, 4_600)),
      entry(5, quote(1, 180_000, 4_700, 4_900)),
      entry(6, quote(1, 300_000, null, 5_000)),
    ])
    expect(cost).toEqual({
      seq: 1,
      ts: NOW,
      ticker: "TEST-1",
      side: "yes",
      quoted: 4_300,
      filledQty: 300,
      paid: (4_300 * 2 + 4_400) / 3,
      paidWithFee: (4_300 * 2 + 4_400) / 3 + 200,
      // These fees are far above the usual ones, and rounding takes 101 of a fill at most.
      rounding: (2 * 101) / 300,
      after: { 60000: 4_500, 180000: 4_800, 300000: null },
      after3m: "both_sides",
      gain3m: 4_800 - ((4_300 * 2 + 4_400) / 3 + 200),
    })
  })

  it("says nothing of a sale that waits at the target, which costs nothing", () => {
    const sale = { ...signal("no", "a"), reason: WAITING_AT_TARGET }
    expect(
      signalCosts([entry(1, sale), entry(2, fill(1, 4_800, 200, 0))])
    ).toEqual([])
  })

  it("tells what rounding took from what the market charges", () => {
    // Two hundredths of a contract at 99¢, each a fill of its own: a cent for each contract where the fee is 0.0693¢.
    const [cost] = signalCosts([
      entry(1, signal("yes", "a")),
      entry(2, fill(1, 9_900, 1, 100)),
      entry(3, fill(1, 9_900, 1, 100)),
    ])
    expect(cost).toMatchObject({ paid: 9_900, paidWithFee: 10_000 })
    expect(cost?.rounding).toBeCloseTo(100 - 6.93, 9)
  })

  it("reads a buy of NO in the price of NO", () => {
    const [cost] = signalCosts([
      entry(1, signal("no", "a")),
      // NO bought where YES sells at 40 cents: 60 cents a contract.
      entry(2, fill(1, 4_000, 100, 0)),
      entry(3, quote(1, 180_000, 3_600, 3_800)),
    ])
    expect(cost).toMatchObject({
      side: "no",
      quoted: 6_000,
      paid: 6_000,
      after: { 180000: 6_300 },
      gain3m: 300,
    })
  })

  it("counts a side that is as good as won or lost, where nobody quotes the other price any more", () => {
    const costs = signalCosts([
      entry(1, signal("yes", "a")),
      entry(2, fill(1, 9_800, 100, 0)),
      entry(3, quote(1, 60_000, 9_900, null)),
      entry(4, quote(1, 180_000, 9_990, null)),
      entry(5, quote(1, 300_000, null, 10)),
      entry(6, signal("no", "b")),
      entry(7, fill(6, 200, 100, 0)),
      // A thin book, not a market that has decided: a contract at 98¢ or 90¢ can still lose.
      entry(8, quote(6, 60_000, 9_890, null)),
      entry(9, quote(6, 180_000, null, 10)),
      entry(10, quote(6, 300_000, null, null)),
    ])
    expect(costs).toMatchObject([
      { after: { 60000: 9_950, 180000: 9_995, 300000: 5 }, gain3m: 195 },
      { after: { 60000: null, 180000: 9_995, 300000: null }, gain3m: 195 },
    ])
  })

  it("says what the price 3 minutes later rests on, and why there is none", () => {
    const after3m = (...lines: SignalLine[]) =>
      signalCosts(
        [signal("yes", "a"), ...lines].map((line, at) => entry(at + 1, line))
      ).map((cost) => cost.after3m)
    const late = { ...signal("yes", "a"), closeTs: NOW + 180_000 }
    expect(after3m(quote(1, 180_000, 9_900, 9_950))).toEqual(["both_sides"])
    expect(after3m(quote(1, 180_000, 9_900, null))).toEqual([
      "empty_side_filled_in",
    ])
    expect(after3m(quote(1, 180_000, 9_000, null))).toEqual([
      "empty_side_left_out",
    ])
    // The quote of another minute says nothing about this one.
    expect(after3m(quote(1, 60_000, 9_900, null))).toEqual(["not_seen"])
    expect(after3m(quote(1, 180_000, null, null))).toEqual(["not_seen"])
    expect(signalCosts([entry(1, late)])).toMatchObject([
      { after3m: "market_closed", gain3m: null },
    ])
  })

  it("has no gain for a signal that did not fill or had no price later, and leaves refused ones out", () => {
    const costs = signalCosts([
      entry(1, signal("yes", "a")),
      entry(2, signal("yes", null)),
      entry(3, signal("yes", "b")),
      entry(4, quote(1, 180_000, 4_700, 4_900)),
      { ...entry(5, fill(3, 4_300, 100, 0)) },
    ])
    expect(costs.map(({ seq, gain3m }) => [seq, gain3m])).toEqual([
      [1, null],
      [3, null],
    ])
  })
})

describe("the silence of a bot", () => {
  it("begins after a minute without a sign of life", () => {
    expect(BOT_SILENT_MS).toBe(60_000)
    expect(isBotSilent(NOW, NOW)).toBe(false)
    expect(isBotSilent(NOW - 60_000, NOW)).toBe(false)
    expect(isBotSilent(NOW - 60_001, NOW)).toBe(true)
  })

  it("does not begin because the bot's clock is ahead of the page's", () => {
    expect(isBotSilent(NOW + 5_000, NOW)).toBe(false)
  })

  it("is assumed when a time is no number", () => {
    expect(isBotSilent(Number.NaN, NOW)).toBe(true)
    expect(isBotSilent(NOW, Number.NaN)).toBe(true)
  })
})

describe("the distance to each stop", () => {
  const limits = {
    ...DEFAULT_LIMITS,
    maxDailyLoss: 25_000_000,
    maxTotalLoss: 100_000_000,
    maxDrawdown: 40_000_000,
  }

  it("is what the run can still lose before the stop ends it", () => {
    expect(
      stopDistances({
        limits,
        pnlToday: -4_250_000,
        pnlTotal: 12_600_000,
        drawdown: 9_000_000,
      })
    ).toEqual([
      { stop: "daily_loss", limit: 25_000_000, left: 20_750_000 },
      // A run that is ahead can lose what it won on top of the limit.
      { stop: "total_loss", limit: 100_000_000, left: 112_600_000 },
      { stop: "drawdown", limit: 40_000_000, left: 31_000_000 },
    ])
  })

  it("leaves out a stop that the owner has not set", () => {
    const books = { pnlToday: -4_250_000, pnlTotal: 0, drawdown: 0 }
    const none = { maxDailyLoss: null, maxTotalLoss: null, maxDrawdown: null }
    expect(stopDistances({ limits: { ...limits, ...none }, ...books })).toEqual(
      []
    )
    expect(
      stopDistances({
        limits: { ...limits, ...none, maxDailyLoss: 60_000_000 },
        ...books,
      })
    ).toEqual([{ stop: "daily_loss", limit: 60_000_000, left: 55_750_000 }])
  })

  it("is zero or less exactly when the bot's own stop fires", () => {
    const day = newYorkDay(NOW)
    const books = (
      today: number,
      before: number,
      peak: number
    ): ReturnType<typeof openAccount> =>
      openAccount(1_000_000_000, {
        days: { "2026-12-01": before, [day]: today },
        peak,
      })
    // The fall from the best point is kept out of the way while the other two are tried.
    const wide = { ...limits, maxDrawdown: 500_000_000 }
    const cases = [
      { account: books(-24_999_999, 0, 0), within: wide, stop: null },
      { account: books(-25_000_000, 0, 0), within: wide, stop: "daily_loss" },
      { account: books(-10_000_000, -89_999_999, 0), within: wide, stop: null },
      {
        account: books(-10_000_000, -90_000_000, 0),
        within: wide,
        stop: "total_loss",
      },
      {
        account: books(-5_000_000, 20_000_000, 54_999_999),
        within: limits,
        stop: null,
      },
      {
        account: books(-5_000_000, 20_000_000, 55_000_000),
        within: limits,
        stop: "drawdown",
      },
    ] as const
    for (const { account, within, stop } of cases) {
      expect(lossStop(account, within, NOW)).toBe(stop)
      const reached = stopDistances({
        limits: within,
        pnlToday: pnlOnDay(account, NOW),
        pnlTotal: totalPnl(account),
        drawdown: drawdown(account),
      })
        .filter(({ left }) => left <= 0)
        .map((distance) => distance.stop)
      expect(reached).toEqual(stop === null ? [] : [stop])
    }
  })
})

describe("the newest turns", () => {
  const turnAt = (minute: number, refused: string | null = null): BotTurn => ({
    ...emptyTurn(market(), NOW + minute * 60_000, NOW, "missed"),
    refused,
  })

  it("keep the last ones only, oldest first", () => {
    let turns: BotTurn[] = []
    for (let minute = 0; minute < TURNS_TOLD + 5; minute++)
      turns = withTurn(turns, turnAt(minute))
    expect(turns).toHaveLength(TURNS_TOLD)
    expect(turns[0]?.turn).toBe(NOW + 5 * 60_000)
    expect(turns.at(-1)?.turn).toBe(NOW + (TURNS_TOLD + 4) * 60_000)
  })

  it("hold a turn once, as it was decided last", () => {
    const turns = withTurn([turnAt(1), turnAt(2)], turnAt(2, "Too large."))
    expect(turns.map(({ refused }) => refused)).toEqual([null, "Too large."])
  })

  it("give each strategy room of its own, for each of its markets", () => {
    const of = (minute: number, leg: string, ticker: string): BotTurn => ({
      ...turnAt(minute),
      leg,
      ticker,
    })
    let turns: BotTurn[] = []
    for (let minute = 0; minute < TURNS_TOLD + 5; minute++) {
      turns = withTurn(turns, of(minute, "btc", "B"))
      turns = withTurn(turns, of(minute, "btc2", "B"))
      for (const ticker of ["E", "S"])
        turns = withTurn(turns, of(minute, "coins", ticker), 2)
    }
    const count = (leg: string, ticker: string): number =>
      turns.filter((one) => one.leg === leg && one.ticker === ticker).length
    expect(count("btc", "B")).toBe(TURNS_TOLD)
    expect(count("btc2", "B")).toBe(TURNS_TOLD)
    expect(count("coins", "E")).toBe(TURNS_TOLD)
    expect(count("coins", "S")).toBe(TURNS_TOLD)
  })

  it("lose those of a strategy that trades no more after an hour", () => {
    const gone = { ...turnAt(0), leg: "eth" }
    const within = withTurn([gone], turnAt(59))
    expect(within).toHaveLength(2)
    expect(withTurn(within, turnAt(60)).map(({ leg }) => leg)).toEqual([
      undefined,
      undefined,
    ])
  })
})
