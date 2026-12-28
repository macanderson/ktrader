import { describe, expect, it } from "vitest"

import { PRESETS } from "../rules/presets"
import { accessFor, isAllowed, missingAccess } from "./access"
import type { Grant } from "./access"
import { access, grant, NOW, STRATEGY, TYPE } from "./testing"

const SIGNALS = grant("signals")
const BOT = grant("bot")
const FIRST = grant("strategy")
const ALL = [SIGNALS, BOT, FIRST]

describe("the order of the three steps", () => {
  it.each<
    [string, Grant[], [signals: boolean, bot: boolean, strategy: boolean]]
  >([
    ["nothing", [], [false, false, false]],
    ["signals", [SIGNALS], [true, false, false]],
    ["signals and bot trading", [SIGNALS, BOT], [true, true, false]],
    ["all three", ALL, [true, true, true]],
    ["bot trading alone", [BOT], [false, false, false]],
    ["a strategy alone", [FIRST], [false, false, false]],
    ["a strategy without bot trading", [SIGNALS, FIRST], [true, false, false]],
    ["a strategy without signals", [BOT, FIRST], [false, false, false]],
  ])(
    "holds for an account with %s",
    (_name, grants, [signals, bot, strategy]) => {
      expect(isAllowed(grants, access("signals"), NOW)).toBe(signals)
      expect(isAllowed(grants, access("bot"), NOW)).toBe(bot)
      expect(isAllowed(grants, access("strategy"), NOW)).toBe(strategy)
    }
  )

  it("is the same for what an operator gave", () => {
    const given = (grants: Grant[]): Grant[] =>
      grants.map((one) => ({ ...one, source: "operator" }))
    expect(isAllowed(given([BOT]), access("bot"), NOW)).toBe(false)
    expect(isAllowed(given(ALL), access("strategy"), NOW)).toBe(true)
  })

  it("names the first step that is missing", () => {
    expect(missingAccess([], access("strategy"))).toEqual(access("signals"))
    expect(missingAccess([SIGNALS], access("strategy"))).toEqual(access("bot"))
    expect(missingAccess([SIGNALS, BOT], access("strategy"))).toEqual(
      access("strategy")
    )
    expect(missingAccess(ALL, access("strategy"))).toBeNull()
  })
})

describe("what a grant is for", () => {
  it("is one contract type only", () => {
    const other = { contractTypeId: "sample-hourly" }
    expect(isAllowed(ALL, access("signals", other), NOW)).toBe(false)
    // Signals for one type do not carry bot trading for another.
    const mixed = [SIGNALS, grant("bot", other)]
    expect(isAllowed(mixed, access("bot"), NOW)).toBe(false)
    expect(isAllowed(mixed, access("bot", other), NOW)).toBe(false)
  })

  it("is one strategy only", () => {
    const second = access("strategy", { strategyId: "sample-15m-second" })
    expect(isAllowed(ALL, second, NOW)).toBe(false)
  })

  it("is nothing when it is unclear which strategy is meant", () => {
    const nameless = { strategyId: null }
    const broken = [SIGNALS, BOT, grant("strategy", nameless)]
    expect(isAllowed(broken, access("strategy", nameless), NOW)).toBe(false)
    const odd = { strategyId: STRATEGY }
    expect(
      isAllowed([grant("signals", odd)], access("signals", odd), NOW)
    ).toBe(false)
  })
})

describe("the time of a grant", () => {
  const during = (changes: Partial<Grant>, now = NOW): boolean =>
    isAllowed([grant("signals", changes)], access("signals"), now)

  it("starts with its first moment", () => {
    expect(during({ fromTs: NOW + 1 })).toBe(false)
    expect(during({ fromTs: NOW })).toBe(true)
  })

  it("is over at its end", () => {
    expect(during({ untilTs: NOW + 1 })).toBe(true)
    expect(during({ untilTs: NOW })).toBe(false)
  })

  it("is over for every later step when an earlier one ends", () => {
    const ended = [grant("signals", { untilTs: NOW }), BOT, FIRST]
    expect(isAllowed(ended, access("bot"), NOW - 1)).toBe(true)
    expect(isAllowed(ended, access("bot"), NOW)).toBe(false)
    expect(isAllowed(ended, access("strategy"), NOW)).toBe(false)
  })

  it("is never now when the time is not known", () => {
    expect(during({}, NaN)).toBe(false)
  })
})

it("refuses to mix the grants of two accounts", () => {
  const mixed = [SIGNALS, grant("bot", { accountId: "account-2" })]
  expect(() => isAllowed(mixed, access("bot"), NOW)).toThrow(/one account/)
})

describe("what a bot needs", () => {
  it("is the strategy when it trades one", () => {
    expect(
      accessFor({
        kind: "strategy",
        contractTypeId: TYPE,
        strategyId: STRATEGY,
        version: 1,
      })
    ).toEqual(access("strategy"))
  })

  it("is only bot trading for a rule of its own", () => {
    const rule = PRESETS[0]?.rule
    if (!rule) throw new Error("no preset")
    const wanted = accessFor({
      kind: "rule",
      contractTypeId: TYPE,
      rule,
      checksum: "",
    })
    expect(wanted).toEqual(access("bot"))
    expect(isAllowed([SIGNALS, BOT], wanted, NOW)).toBe(true)
  })
})
