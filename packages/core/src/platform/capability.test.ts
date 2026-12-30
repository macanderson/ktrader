import { describe, expect, it } from "vitest"

import {
  callProblem,
  CAPABILITY_EFFECTS,
  capabilityProblem,
  mandateProblem,
  PERSON_ONLY,
} from "./capability"
import type {
  Caller,
  Capability,
  CapabilityCall,
  CapabilityEffect,
  CapabilityMeasure,
  Mandate,
  MandateRange,
} from "./capability"
import { NOW } from "./testing"

const DAY = 86_400_000
const ACCOUNT = "account-1"

const PERSON: Caller = { kind: "person", accountId: ACCOUNT, userId: "user-1" }
const AGENT: Caller = { kind: "agent", accountId: ACCOUNT, agentId: "agent-1" }

const PAPER = { id: "bot-paper", realMoney: false }
const REAL = { id: "bot-real", realMoney: true }

const LARGEST: CapabilityMeasure = {
  id: "maxOrderContracts",
  title: "the largest order",
}
const CLOSEST: CapabilityMeasure = {
  id: "minSecondsToClose",
  title: "the time left before the end",
}
const FASTEST: CapabilityMeasure = {
  id: "maxOrdersPerMinute",
  title: "the orders in a minute",
}

/** One made-up capability for an effect. A setting sets the three measures above. */
const capability = (
  effect: CapabilityEffect,
  changes: Partial<Capability> = {}
): Capability => ({
  id: `do_${effect}`,
  title: `Do the ${effect} thing`,
  effect,
  measures: effect === "setting" ? [LARGEST, CLOSEST, FASTEST] : [],
  onBot: effect === "setting" || effect === "strategy" || effect === "power",
  ...changes,
})

const ALL = CAPABILITY_EFFECTS.map((effect) => capability(effect))
const SETTING = capability("setting")

const WIDE: MandateRange = { min: 1, max: 500, off: true }

/** A mandate for the agent above, since yesterday and without an end. */
const mandate = (changes: Partial<Mandate> = {}): Mandate => ({
  id: "mandate-1",
  accountId: ACCOUNT,
  agentId: "agent-1",
  givenBy: "user-1",
  purpose: "Keep the limits in step with the account.",
  capabilities: [SETTING.id],
  bots: [PAPER.id, REAL.id],
  ranges: { [LARGEST.id]: WIDE, [CLOSEST.id]: WIDE, [FASTEST.id]: WIDE },
  fromTs: NOW - DAY,
  untilTs: null,
  endedTs: null,
  ...changes,
})

/**
 * A mandate as nobody could give it: every capability, every bot, every measure at any
 * value. `mandateProblem` refuses it. It stands for a row that reached storage some other way.
 */
const EVERYTHING = mandate({
  capabilities: ALL.map(({ id }) => id),
  ranges: Object.fromEntries(
    [LARGEST, CLOSEST, FASTEST].map(({ id }) => [
      id,
      { min: -1e12, max: 1e12, off: true },
    ])
  ),
})

/** A call of a capability, for the paper bot where it acts on a bot. */
const call = (
  { onBot }: Capability,
  values: Record<string, number | null> = {},
  changes: Partial<CapabilityCall> = {}
): CapabilityCall => ({
  accountId: ACCOUNT,
  bot: onBot ? PAPER : null,
  values,
  ...changes,
})

const code = (
  caller: Caller,
  what: Capability,
  made: CapabilityCall,
  mandates: Mandate[] = [mandate()]
): string | null => callProblem(caller, what, made, mandates, NOW)?.code ?? null

describe("the locks", () => {
  it("are the three effects that only a person has", () => {
    expect(PERSON_ONLY).toEqual(["permission", "money", "record"])
  })

  it.each(PERSON_ONLY)(
    "refuses an agent a capability of the effect %s, whatever its mandates say",
    (effect) => {
      const locked = capability(effect)
      const refusal = callProblem(
        AGENT,
        locked,
        call(locked),
        [EVERYTHING],
        NOW
      )
      expect(refusal?.code).toBe("person_required")
      expect(refusal?.reason).toBe(
        `Only a signed-in person can do this. Open ktrader to do the ${effect} thing.`
      )
      expect(code(PERSON, locked, call(locked), [])).toBeNull()
    }
  )

  it("lets an agent with every mandate do exactly what is not locked", () => {
    const open: string[] = []
    for (const one of ALL)
      for (const bot of one.onBot ? [PAPER, REAL] : [null])
        if (code(AGENT, one, call(one, {}, { bot }), [EVERYTHING]) === null)
          open.push(`${one.effect} ${bot === null ? "-" : bot.id}`)
    expect(open).toEqual([
      "ask -",
      "read -",
      "study -",
      "setting bot-paper",
      "setting bot-real",
      "strategy bot-paper",
      "strategy bot-real",
      "power bot-paper",
      "power bot-real",
    ])
  })

  it("leaves the start and the strategy of a bot with real money to the mandate", () => {
    for (const effect of ["power", "strategy"] as const) {
      const one = capability(effect)
      const real = call(one, {}, { bot: REAL })
      const allowed = mandate({ capabilities: [one.id], ranges: {} })
      expect(code(AGENT, one, real, [allowed])).toBeNull()
      expect(code(AGENT, one, real, [])).toBe("no_mandate")
      expect(code(AGENT, one, real, [{ ...allowed, bots: [PAPER.id] }])).toBe(
        "no_mandate"
      )
      expect(code(PERSON, one, real, [])).toBeNull()
    }
  })

  it("lets an agent set a value that stops the bot when the mandate has it in range", () => {
    const stop = call(SETTING, { [LARGEST.id]: 0 })
    const range = { min: 0, max: 50, off: false }
    const allowed = mandate({ ranges: { [LARGEST.id]: range } })
    expect(mandateProblem(allowed, ALL)).toBeNull()
    expect(code(AGENT, SETTING, stop, [allowed])).toBeNull()
    expect(code(AGENT, SETTING, stop)).toBe("outside_range")
  })

  it("wants every strategy capability to act on one bot", () => {
    const loose = capability("strategy", { onBot: false })
    expect(capabilityProblem(loose)).toBe(
      "do_strategy chooses what a bot trades, so it acts on one bot."
    )
  })
})

describe("a mandate", () => {
  it("is needed for everything but asking", () => {
    for (const effect of [
      "read",
      "study",
      "setting",
      "strategy",
      "power",
    ] as const) {
      const one = capability(effect)
      expect(code(AGENT, one, call(one), [])).toBe("no_mandate")
    }
    const ask = capability("ask")
    expect(code(AGENT, ask, call(ask), [])).toBeNull()
  })

  it.each<[string, Partial<Mandate>]>([
    ["is for another agent", { agentId: "agent-2" }],
    ["is for another account", { accountId: "account-2" }],
    ["has not begun", { fromTs: NOW + 1 }],
    ["has run out", { untilTs: NOW }],
    ["was ended", { endedTs: NOW }],
    ["names other capabilities", { capabilities: ["do_read"] }],
    ["names other bots", { bots: [REAL.id] }],
  ])("counts for nothing when it %s", (_name, changes) => {
    expect(code(AGENT, SETTING, call(SETTING), [mandate(changes)])).toBe(
      "no_mandate"
    )
  })

  it("counts until its last moment", () => {
    const made = call(SETTING)
    expect(code(AGENT, SETTING, made, [mandate({ fromTs: NOW })])).toBeNull()
    expect(code(AGENT, SETTING, made, [mandate({ untilTs: NOW + 1 })])).toBe(
      null
    )
    expect(code(AGENT, SETTING, made, [mandate({ endedTs: NOW + 1 })])).toBe(
      null
    )
  })

  it("says in the refusal what is missing and who can give it", () => {
    expect(callProblem(AGENT, SETTING, call(SETTING), [], NOW)).toEqual({
      code: "no_mandate",
      reason:
        "This agent has no mandate to do the setting thing for this bot. A signed-in person can give one in ktrader.",
    })
  })
})

describe("the range of a measure", () => {
  const narrow = (range: Partial<MandateRange>): Mandate[] => [
    mandate({
      ranges: { [FASTEST.id]: { min: 2, max: 8, off: false, ...range } },
    }),
  ]
  const set = (value: number | null): CapabilityCall =>
    call(SETTING, { [FASTEST.id]: value })

  it.each<[number, string | null]>([
    [2, null],
    [8, null],
    [5, null],
    [1.999, "outside_range"],
    [8.001, "outside_range"],
    [Number.NaN, "outside_range"],
    [Number.POSITIVE_INFINITY, "outside_range"],
  ])("holds %d: %s", (value, expected) => {
    expect(code(AGENT, SETTING, set(value), narrow({}))).toBe(expected)
  })

  it("lets an agent switch a measure off only when the mandate says so", () => {
    expect(code(AGENT, SETTING, set(null), narrow({}))).toBe("outside_range")
    expect(code(AGENT, SETTING, set(null), narrow({ off: true }))).toBeNull()
  })

  it("names the measure and holds no number", () => {
    expect(callProblem(AGENT, SETTING, set(9), narrow({}), NOW)).toEqual({
      code: "outside_range",
      reason:
        "This agent's mandate does not allow that value for the orders in a minute. A signed-in person can change the mandate in ktrader.",
      measureId: "maxOrdersPerMinute",
    })
  })

  it("is needed for every measure that a call sets", () => {
    const both = call(SETTING, { [FASTEST.id]: 5, [LARGEST.id]: 5 })
    expect(code(AGENT, SETTING, both, narrow({}))).toBe("outside_range")
    // A measure that the call leaves out needs none.
    expect(code(AGENT, SETTING, call(SETTING), narrow({}))).toBeNull()
  })

  it("counts for nothing when it is not a range", () => {
    expect(code(AGENT, SETTING, set(5), narrow({ min: 8, max: 2 }))).toBe(
      "outside_range"
    )
    expect(code(AGENT, SETTING, set(5), narrow({ min: Number.NaN }))).toBe(
      "outside_range"
    )
  })

  it("is enough in one of several mandates, and two mandates do not add up", () => {
    const fast = mandate({ id: "a", ranges: { [FASTEST.id]: WIDE } })
    const large = mandate({ id: "b", ranges: { [LARGEST.id]: WIDE } })
    expect(code(AGENT, SETTING, set(100), [...narrow({}), fast])).toBeNull()
    const both = call(SETTING, { [FASTEST.id]: 5, [LARGEST.id]: 5 })
    expect(code(AGENT, SETTING, both, [fast, large])).toBe("outside_range")
  })

  it("is not found in what every object has", () => {
    const odd: CapabilityMeasure = {
      id: "constructor",
      title: "it",
    }
    const setting = capability("setting", { measures: [odd] })
    const made = call(setting, { constructor: 1 })
    expect(code(AGENT, setting, made, [mandate({ ranges: {} })])).toBe(
      "outside_range"
    )
  })
})

describe("the shape of a call", () => {
  it("is for the caller's own account", () => {
    const other = call(SETTING, {}, { accountId: "account-2" })
    expect(code(PERSON, SETTING, other)).toBe("other_account")
    expect(code(AGENT, SETTING, other, [EVERYTHING])).toBe("other_account")
  })

  it("names a bot exactly when the capability acts on one", () => {
    const read = capability("read")
    expect(code(PERSON, SETTING, call(SETTING, {}, { bot: null }))).toBe(
      "bad_call"
    )
    expect(code(PERSON, read, call(read, {}, { bot: PAPER }))).toBe("bad_call")
  })

  it("sets only what the capability sets", () => {
    expect(code(PERSON, SETTING, call(SETTING, { maxTotalLoss: 1 }))).toBe(
      "bad_call"
    )
  })
})

describe("what a person can give", () => {
  it("is a mandate for what is not locked", () => {
    expect(mandateProblem(mandate(), ALL)).toBeNull()
    expect(
      mandateProblem(
        mandate({
          capabilities: [
            "do_ask",
            "do_read",
            "do_study",
            "do_strategy",
            "do_power",
          ],
          ranges: {},
        }),
        ALL
      )
    ).toBeNull()
  })

  it.each(PERSON_ONLY)("is never a capability of the effect %s", (effect) => {
    expect(
      mandateProblem(
        mandate({ capabilities: [`do_${effect}`], ranges: {} }),
        ALL
      )
    ).toBe(
      `No mandate can let an agent do the ${effect} thing. Only a signed-in person does that.`
    )
  })

  it("is not everything at once", () => {
    expect(mandateProblem(EVERYTHING, ALL)).not.toBeNull()
  })

  it.each<[string, Partial<Mandate>, string]>([
    ["no purpose", { purpose: " " }, "A mandate says what it is for."],
    [
      "an end before its start",
      { untilTs: NOW - DAY },
      "A mandate ends after it begins.",
    ],
    [
      "no capability",
      { capabilities: [], ranges: {} },
      "A mandate names at least one capability.",
    ],
    [
      "a capability that does not exist",
      { capabilities: ["do_all"] },
      "There is no capability do_all.",
    ],
    [
      "a range for a measure that nothing in it sets",
      { ranges: { maxTotalLoss: WIDE } },
      "None of the capabilities in this mandate sets maxTotalLoss.",
    ],
    [
      "a range that is upside down",
      { ranges: { [FASTEST.id]: { min: 9, max: 1, off: false } } },
      "The range for the orders in a minute needs a lowest and a highest number, in that order.",
    ],
  ])("is refused with %s", (_name, changes, sentence) => {
    expect(mandateProblem(mandate(changes), ALL)).toBe(sentence)
  })
})

describe("a capability as it is declared", () => {
  it("is in order for each effect", () => {
    for (const one of ALL) expect(capabilityProblem(one)).toBeNull()
  })

  it.each<[string, Partial<Capability>, string]>([
    [
      "an id that is not lowercase words with underscores",
      { id: "setBotLimits" },
      "The id setBotLimits has to be lowercase words with underscores.",
    ],
    ["no title", { title: "" }, "do_setting needs a title."],
    [
      "a measure twice",
      { measures: [FASTEST, FASTEST] },
      "do_setting names a measure twice.",
    ],
  ])("is refused with %s", (_name, changes, sentence) => {
    expect(capabilityProblem(capability("setting", changes))).toBe(sentence)
  })

  it("has measures only when it is a setting", () => {
    expect(capabilityProblem(capability("read", { measures: [FASTEST] }))).toBe(
      "do_read is no setting, so it sets no measure."
    )
  })
})
