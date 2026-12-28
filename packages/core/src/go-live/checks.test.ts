import { describe, expect, it } from "vitest"

import { defaultPlan, ruleChecksum } from "../bot"
import { DOLLAR } from "../units"
import {
  ACCOUNT_CHECK_MAX_AGE_MS,
  LEARNED_MAX_AGE_MS,
  LIVE_MAX_ORDER_CONTRACTS,
  liveChecks,
} from "./checks"
import type { LiveCheckId, LiveFacts } from "./checks"
import {
  acceptance,
  books,
  NO_MOMENT,
  NO_NAME,
  NO_NUMBER,
  NO_RECORD,
  NO_SWITCH,
  NOW,
  setAt,
  show,
  unreadable,
} from "./testing"
import type { Path } from "./testing"

const ALL: readonly LiveCheckId[] = [
  "allowed",
  "acceptance",
  "order_size",
  "rule",
  "budget",
  "rehearsal",
  "stop_drill",
  "positions",
  "cash",
  "weights",
]
/** They all go by the acceptance, so none of them can pass without a valid one. */
const BY_ACCEPTANCE: readonly LiveCheckId[] = [
  "acceptance",
  "order_size",
  "rule",
  "budget",
  "cash",
]
const CODE = "0123abc"

/** Facts that nothing is wrong with. */
const facts = (changes: Partial<LiveFacts> = {}): LiveFacts => ({
  now: NOW,
  allowLive: true,
  acceptance: acceptance(),
  books: books(),
  planChecksum: "r1-made-up",
  codeVersion: CODE,
  rehearsal: { codeVersion: CODE, passedTs: NOW - 3_600_000 },
  stopDrill: { codeVersion: CODE, passedTs: NOW - 1_800_000 },
  account: { positionsMatch: true, cash: 200 * DOLLAR, checkedTs: NOW - 1_000 },
  learnedTs: NOW - 8 * 3_600_000,
  ...changes,
})

const account = (
  changes: Partial<NonNullable<LiveFacts["account"]>> = {}
): Pick<LiveFacts, "account"> => ({
  account: {
    positionsMatch: true,
    cash: 200 * DOLLAR,
    checkedTs: NOW,
    ...changes,
  },
})

/** The checks that fail. Looks on the way whether the list itself is whole. */
function failed(given: unknown): LiveCheckId[] {
  const checks = liveChecks(given as LiveFacts)
  expect(checks.map(({ id }) => id)).toEqual(ALL)
  for (const { ok, reason } of checks) {
    expect(typeof ok).toBe("boolean")
    // One sentence: a capital letter, and a single full stop at the end.
    expect(reason).toMatch(/^[A-Z][^.\n]*\.$/)
  }
  return checks.filter(({ ok }) => !ok).map(({ id }) => id)
}

const reasonOf = (id: LiveCheckId, given: LiveFacts): string | undefined =>
  liveChecks(given).find((check) => check.id === id)?.reason

describe("the checks before real money", () => {
  it("all pass when everything is in order, and say so", () => {
    expect(failed(facts())).toEqual([])
    expect(liveChecks(facts()).map(({ reason }) => reason)).toEqual([
      "Real money is allowed in the bot's environment.",
      "A loss budget has been accepted.",
      "The accepted order size is at most 10 contracts.",
      "The loss budget was accepted for the rule in the plan.",
      "Part of the loss budget is left.",
      "The rehearsal was passed by the code that would trade.",
      "The stop drill was passed by the code that would trade.",
      "The account holds the same positions as the bot's books.",
      "The cash in the account covers what is left of the loss budget.",
      "The learned weights are fresh.",
    ])
  })

  it("take the checksum as the bot names a rule", () => {
    const checksum = ruleChecksum(defaultPlan().rule)
    const given = facts({
      acceptance: acceptance({ ruleChecksum: checksum }),
      planChecksum: checksum,
    })
    expect(failed(given)).toEqual([])
  })

  it("ask for no waiting time: all of it may have happened just now", () => {
    const given = facts({
      acceptance: acceptance({ acceptedTs: NOW }),
      rehearsal: { codeVersion: CODE, passedTs: NOW },
      stopDrill: { codeVersion: CODE, passedTs: NOW },
      ...account(),
      learnedTs: NOW,
    })
    expect(failed(given)).toEqual([])
  })

  it("never speak of a number of days or signals", () => {
    const nothing = {
      acceptance: null,
      books: null,
      planChecksum: null,
      rehearsal: null,
      stopDrill: null,
      account: null,
      learnedTs: null,
    }
    const old = facts({ ...account({ checkedTs: 1 }), learnedTs: 1 })
    for (const given of [facts(), facts(nothing), old])
      for (const { reason } of liveChecks(given))
        expect(reason).not.toMatch(/\b(days?|weeks?|signals?|evidence)\b/i)
  })

  it("say what is missing on the first day", () => {
    const given = facts({
      allowLive: false,
      acceptance: null,
      books: null,
      planChecksum: null,
      rehearsal: null,
      stopDrill: null,
      account: null,
      learnedTs: null,
    })
    expect(failed(given)).toEqual(ALL)
    expect(reasonOf("allowed", given)).toContain("not allowed")
    expect(reasonOf("acceptance", given)).toBe(
      "No loss budget has been accepted."
    )
    expect(reasonOf("rehearsal", given)).toBe(
      "The rehearsal has not been passed yet."
    )
    expect(reasonOf("stop_drill", given)).toBe(
      "The stop drill has not been passed yet."
    )
    expect(reasonOf("positions", given)).toBe(
      "The account has not been checked."
    )
    expect(reasonOf("weights", given)).toBe("There are no learned weights.")
  })
})

describe("the accepted loss budget", () => {
  it("allows ten contracts in one order and not eleven", () => {
    expect(LIVE_MAX_ORDER_CONTRACTS).toBe(10)
    const of = (maxOrderContracts: number): LiveFacts =>
      facts({ acceptance: acceptance({ maxOrderContracts }) })
    expect(failed(of(1))).toEqual([])
    expect(failed(of(10))).toEqual([])
    expect(failed(of(11))).toEqual(["order_size"])
    expect(reasonOf("order_size", of(11))).toBe(
      "The accepted order size is 11 contracts, and at most 10 are allowed."
    )
  })

  it("counts only for the rule in the plan", () => {
    const given = facts({ planChecksum: "r1-another" })
    expect(failed(given)).toEqual(["rule"])
    expect(reasonOf("rule", given)).toContain("another rule")
    expect(failed(facts({ planChecksum: null }))).toEqual(["rule"])
  })

  it("has to have something left", () => {
    const after = (booked: number): LiveFacts =>
      facts({ books: books({ booked }) })
    expect(failed(after(-50 * DOLLAR + 1))).toEqual([])
    expect(failed(after(-50 * DOLLAR))).toEqual(["budget", "cash"])
    expect(failed(after(-50 * DOLLAR - 1))).toEqual(["budget", "cash"])
    expect(reasonOf("budget", after(-50 * DOLLAR))).toBe(
      "The loss budget is used up."
    )
  })

  it("is not measured with the books of another one", () => {
    const given = facts({ books: books({ acceptanceId: "acceptance-2" }) })
    expect(failed(given)).toEqual(["budget", "cash"])
    expect(reasonOf("budget", given)).toContain("another loss budget")
  })

  it("has to be covered by the cash in the account", () => {
    const of = (cash: number, booked = 0): LiveFacts =>
      facts({ ...account({ cash }), books: books({ booked }) })
    expect(failed(of(50 * DOLLAR))).toEqual([])
    expect(failed(of(50 * DOLLAR - 1))).toEqual(["cash"])
    expect(failed(of(0))).toEqual(["cash"])
    expect(failed(of(-50 * DOLLAR))).toEqual(["cash"])
    // After a loss only what is left has to be there.
    expect(failed(of(30 * DOLLAR, -20 * DOLLAR))).toEqual([])
    expect(failed(of(30 * DOLLAR - 1, -20 * DOLLAR))).toEqual(["cash"])
    // A profit does not raise what may be lost, so it does not raise what has to be there.
    expect(failed(of(50 * DOLLAR, 20 * DOLLAR))).toEqual([])
  })
})

describe("the rehearsal and the stop drill", () => {
  it.each([
    ["rehearsal", "rehearsal"],
    ["stopDrill", "stop_drill"],
  ] as const)("count only for the same code: %s", (key, id) => {
    const other = { codeVersion: "4567def", passedTs: NOW - 1_000 }
    const given = facts({ [key]: other })
    expect(failed(given)).toEqual([id])
    expect(reasonOf(id, given)).toContain("was not passed by the version")
  })

  it("count for no code without a name, not even when both have none", () => {
    for (const codeVersion of ["", " "]) {
      const trial = { codeVersion, passedTs: NOW - 1_000 }
      const given = facts({ codeVersion, rehearsal: trial, stopDrill: trial })
      expect(failed(given)).toEqual(["rehearsal", "stop_drill"])
    }
  })

  it("do not run out while the code stays the same", () => {
    const trial = { codeVersion: CODE, passedTs: NOW - 400 * 24 * 3_600_000 }
    expect(failed(facts({ rehearsal: trial, stopDrill: trial }))).toEqual([])
  })
})

describe("the account and the learned weights", () => {
  it("have to agree with the bot's books about the positions", () => {
    expect(failed(facts(account({ positionsMatch: false })))).toEqual([
      "positions",
    ])
  })

  it("let the check of the account be five minutes old and no older", () => {
    expect(ACCOUNT_CHECK_MAX_AGE_MS).toBe(300_000)
    const aged = (ms: number): LiveFacts =>
      facts(account({ checkedTs: NOW - ms }))
    expect(failed(aged(300_000))).toEqual([])
    expect(failed(aged(300_001))).toEqual(["positions", "cash"])
    expect(reasonOf("positions", aged(300_001))).toBe(
      "The check of the account is more than 5 minutes old."
    )
  })

  it("let the learned weights be 36 hours old and no older", () => {
    expect(LEARNED_MAX_AGE_MS).toBe(129_600_000)
    const aged = (ms: number): LiveFacts => facts({ learnedTs: NOW - ms })
    expect(failed(aged(129_600_000))).toEqual([])
    expect(failed(aged(129_600_001))).toEqual(["weights"])
    expect(reasonOf("weights", aged(129_600_001))).toBe(
      "The last update of the learned weights is more than 36 hours old."
    )
  })
})

describe("a time in the future", () => {
  it.each<[Path, readonly LiveCheckId[]]>([
    [["acceptance", "acceptedTs"], BY_ACCEPTANCE],
    [["rehearsal", "passedTs"], ["rehearsal"]],
    [["stopDrill", "passedTs"], ["stop_drill"]],
    [
      ["account", "checkedTs"],
      ["positions", "cash"],
    ],
    [["learnedTs"], ["weights"]],
  ])("is a mistake beyond one second: %j", (path, ids) => {
    expect(failed(setAt(facts(), path, NOW + 1_000))).toEqual([])
    const late = setAt(facts(), path, NOW + 1_001)
    expect(failed(late)).toEqual(ids)
    for (const id of ids)
      expect(reasonOf(id, late as LiveFacts)).toContain("dated in the future")
  })
})

describe("a fact that is missing, broken or not a number", () => {
  it.each<[Path, readonly unknown[], readonly LiveCheckId[]]>([
    [["now"], NO_MOMENT, ALL.filter((id) => id !== "allowed")],
    [["allowLive"], NO_SWITCH, ["allowed"]],
    [["acceptance"], NO_RECORD, BY_ACCEPTANCE],
    [["acceptance", "id"], NO_NAME, BY_ACCEPTANCE],
    [["acceptance", "acceptedTs"], NO_MOMENT, BY_ACCEPTANCE],
    [["acceptance", "budget"], [...NO_NUMBER, 0, -1], BY_ACCEPTANCE],
    [["acceptance", "maxOrderContracts"], [...NO_NUMBER, 0, -1], BY_ACCEPTANCE],
    [["acceptance", "ruleChecksum"], NO_NAME, BY_ACCEPTANCE],
    [["books"], NO_RECORD, ["budget", "cash"]],
    [["books", "acceptanceId"], NO_NAME, ["budget", "cash"]],
    [["books", "booked"], NO_NUMBER, ["budget", "cash"]],
    [["planChecksum"], NO_NAME, ["rule"]],
    [["codeVersion"], NO_NAME, ["rehearsal", "stop_drill"]],
    [["rehearsal"], NO_RECORD, ["rehearsal"]],
    [["rehearsal", "codeVersion"], NO_NAME, ["rehearsal"]],
    [["rehearsal", "passedTs"], NO_MOMENT, ["rehearsal"]],
    [["stopDrill"], NO_RECORD, ["stop_drill"]],
    [["stopDrill", "codeVersion"], NO_NAME, ["stop_drill"]],
    [["stopDrill", "passedTs"], NO_MOMENT, ["stop_drill"]],
    [["account"], NO_RECORD, ["positions", "cash"]],
    [["account", "positionsMatch"], NO_SWITCH, ["positions"]],
    [["account", "cash"], NO_NUMBER, ["cash"]],
    [["account", "checkedTs"], NO_MOMENT, ["positions", "cash"]],
    [["learnedTs"], NO_MOMENT, ["weights"]],
  ])("fails the checks that go by it: %j", (path, values, ids) => {
    for (const value of values)
      expect(
        failed(setAt(facts(), path, value)),
        `${path.join(".")} = ${show(value)}`
      ).toEqual(ids)
  })

  it("fails every check when there are no facts at all", () => {
    for (const nothing of [undefined, null, 7, NaN, "x", [], {}, unreadable()])
      expect(failed(nothing)).toEqual(ALL)
  })

  it("does not stop the other checks when a part cannot even be read", () => {
    const broken = unreadable()
    for (const [key, ids] of [
      ["acceptance", BY_ACCEPTANCE],
      ["books", ["budget", "cash"]],
      ["rehearsal", ["rehearsal"]],
      ["stopDrill", ["stop_drill"]],
      ["account", ["positions", "cash"]],
    ] as const)
      expect(failed(setAt(facts(), [key], broken)), key).toEqual(ids)
  })
})
