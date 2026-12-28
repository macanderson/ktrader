import { describe, expect, it } from "vitest"

import { DEFAULT_LIMITS, defaultPlan, ruleChecksum } from "../bot"
import { openAccount } from "../risk/account"
import { checkOrder, combineLimits } from "../risk/limits"
import { market, requestWith } from "../sim/testing"
import { newYorkDay } from "../time"
import { CONTRACT, DOLLAR } from "../units"
import { budgetLeft } from "./budget"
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
  CHECKSUM,
  NO_MOMENT,
  NO_CHECKSUM,
  NO_COMMIT,
  NO_ID,
  NO_NUMBER,
  NO_RECORD,
  NO_SWITCH,
  NOW,
  OTHER_CHECKSUM,
  setAt,
  shifty,
  show,
  unreadable,
} from "./testing"
import type { Path } from "./testing"
import { EARLIEST_TS } from "./values"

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
const CODE = "0123456789".repeat(4)
const OTHER_CODE = "abcdef0123".repeat(4)

/** Facts that nothing is wrong with. */
const facts = (changes: Partial<LiveFacts> = {}): LiveFacts => ({
  now: NOW,
  allowLive: true,
  acceptance: acceptance(),
  books: books(),
  planChecksum: CHECKSUM,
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
      "All of the loss budget is left.",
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
    const past = NOW - 10 * 24 * 3_600_000
    const old = facts({ ...account({ checkedTs: past }), learnedTs: past })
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
    const given = facts({ planChecksum: OTHER_CHECKSUM })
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
    const other = { codeVersion: OTHER_CODE, passedTs: NOW - 1_000 }
    const given = facts({ [key]: other })
    expect(failed(given)).toEqual([id])
    expect(reasonOf(id, given)).toContain("was passed by other code")
  })

  it("count for no code without a commit, not even when all three say the same", () => {
    for (const codeVersion of NO_COMMIT) {
      const trial = { codeVersion, passedTs: NOW - 1_000 }
      const given = { ...facts(), codeVersion, rehearsal: trial }
      expect(failed({ ...given, stopDrill: trial }), show(codeVersion)).toEqual(
        ["rehearsal", "stop_drill"]
      )
    }
  })

  it("do not run out while the code stays the same", () => {
    const trial = { codeVersion: CODE, passedTs: EARLIEST_TS }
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
    [["acceptance", "id"], NO_ID, BY_ACCEPTANCE],
    [["acceptance", "acceptedTs"], NO_MOMENT, BY_ACCEPTANCE],
    [["acceptance", "budget"], [...NO_NUMBER, 0, -1], BY_ACCEPTANCE],
    [["acceptance", "maxOrderContracts"], [...NO_NUMBER, 0, -1], BY_ACCEPTANCE],
    [["acceptance", "ruleChecksum"], NO_CHECKSUM, BY_ACCEPTANCE],
    [["books"], NO_RECORD, ["budget", "cash"]],
    [["books", "acceptanceId"], NO_ID, ["budget", "cash"]],
    [["books", "booked"], NO_NUMBER, ["budget", "cash"]],
    [["planChecksum"], NO_CHECKSUM, ["rule"]],
    [["codeVersion"], NO_COMMIT, ["rehearsal", "stop_drill"]],
    [["rehearsal"], NO_RECORD, ["rehearsal"]],
    [["rehearsal", "codeVersion"], NO_COMMIT, ["rehearsal"]],
    [["rehearsal", "passedTs"], NO_MOMENT, ["rehearsal"]],
    [["stopDrill"], NO_RECORD, ["stop_drill"]],
    [["stopDrill", "codeVersion"], NO_COMMIT, ["stop_drill"]],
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

describe("facts that are not what they seem", () => {
  it("are read once, so the second answer changes nothing", () => {
    // Too many contracts at first, few enough at the second look.
    const sizes = shifty(acceptance(), "maxOrderContracts", [500, 10])
    const large = setAt(facts(), ["acceptance"], sizes)
    expect(failed(large)).toEqual(["order_size"])
    // The other way round it is the size that was read that counts.
    const other = shifty(acceptance(), "maxOrderContracts", [10, 500])
    expect(failed(setAt(facts(), ["acceptance"], other))).toEqual([])
  })

  it("are read once by all checks together", () => {
    for (const [key, good, ids] of [
      ["now", NOW, ALL.filter((id) => id !== "allowed")],
      ["allowLive", true, ["allowed"]],
      ["acceptance", acceptance(), BY_ACCEPTANCE],
      ["books", books(), ["budget", "cash"]],
      ["planChecksum", CHECKSUM, ["rule"]],
      ["codeVersion", CODE, ["rehearsal", "stop_drill"]],
      ["rehearsal", facts().rehearsal, ["rehearsal"]],
      ["stopDrill", facts().stopDrill, ["stop_drill"]],
      ["account", facts().account, ["positions", "cash"]],
      ["learnedTs", NOW, ["weights"]],
    ] as const) {
      expect(failed(shifty(facts(), key, [good, null])), key).toEqual([])
      expect(failed(shifty(facts(), key, [null, good])), key).toEqual(ids)
    }
  })

  it("count for nothing when they are only inherited", () => {
    expect(failed(Object.create(facts()))).toEqual(ALL)
    for (const [key, ids] of [
      ["acceptance", BY_ACCEPTANCE],
      ["books", ["budget", "cash"]],
      ["rehearsal", ["rehearsal"]],
      ["stopDrill", ["stop_drill"]],
      ["account", ["positions", "cash"]],
    ] as const) {
      const heir: unknown = Object.create(facts()[key])
      expect(failed(setAt(facts(), [key], heir)), key).toEqual(ids)
    }
  })

  it("count for nothing when every object has them", () => {
    const everything = Object.prototype as { allowLive?: boolean }
    try {
      everything.allowLive = true
      const { allowLive, ...rest } = facts()
      expect(allowLive).toBe(true)
      expect(failed(rest)).toEqual(["allowed"])
    } finally {
      delete everything.allowLive
    }
  })
})

describe("the reason", () => {
  const NO_BOOKS = "The books of the runs with real money are missing."
  const BAD_BOOKS = "The books of the runs with real money make no sense."
  const OTHER_BOOKS =
    "The books of the runs with real money belong to another loss budget."
  const bad = [] as unknown

  it("says whether all of the budget is left or a part", () => {
    const after = (booked: number): string | undefined =>
      reasonOf("budget", facts({ books: books({ booked }) }))
    expect(after(0)).toBe("All of the loss budget is left.")
    expect(after(20 * DOLLAR)).toBe("All of the loss budget is left.")
    expect(after(-1)).toBe("Part of the loss budget is left.")
  })

  it.each<[LiveCheckId, string, Path, unknown]>([
    ["budget", NO_BOOKS, ["books"], null],
    ["cash", NO_BOOKS, ["books"], null],
    ["budget", BAD_BOOKS, ["books"], bad],
    ["cash", BAD_BOOKS, ["books", "booked"], NaN],
    ["budget", OTHER_BOOKS, ["books", "acceptanceId"], "acceptance-2"],
    ["cash", OTHER_BOOKS, ["books", "acceptanceId"], "acceptance-2"],
    ["cash", "The loss budget is used up.", ["books", "booked"], -50 * DOLLAR],
    ["cash", "The cash in the account is not known.", ["account", "cash"], NaN],
    [
      "acceptance",
      "No loss budget has been accepted.",
      ["acceptance"],
      undefined,
    ],
    [
      "acceptance",
      "The accepted loss budget is incomplete or makes no sense.",
      ["acceptance"],
      bad,
    ],
    [
      "allowed",
      "It is not known whether the bot's environment allows real money.",
      ["allowLive"],
      undefined,
    ],
    [
      "allowed",
      "Real money is not allowed in the bot's environment.",
      ["allowLive"],
      false,
    ],
    ["rule", "The rule in the plan has no checksum.", ["planChecksum"], null],
    [
      "rule",
      "The checksum of the rule in the plan makes no sense.",
      ["planChecksum"],
      "undefined",
    ],
    [
      "positions",
      "It is not known whether the account holds the same positions as the bot's books.",
      ["account", "positionsMatch"],
      undefined,
    ],
    [
      "positions",
      "The account does not hold the same positions as the bot's books.",
      ["account", "positionsMatch"],
      false,
    ],
    ["positions", "The account has not been checked.", ["account"], null],
    [
      "positions",
      "The check of the account has no valid time.",
      ["account"],
      unreadable(),
    ],
    [
      "rehearsal",
      "The rehearsal has not been passed yet.",
      ["rehearsal"],
      null,
    ],
    [
      "rehearsal",
      "The record of the rehearsal does not name a commit.",
      ["rehearsal"],
      unreadable(),
    ],
    [
      "stop_drill",
      "The record of the stop drill has no valid time.",
      ["stopDrill", "passedTs"],
      1,
    ],
    [
      "stop_drill",
      "The commit of the code that would trade is not known.",
      ["codeVersion"],
      "unknown",
    ],
    ["weights", "There are no learned weights.", ["learnedTs"], null],
    [
      "weights",
      "The last update of the learned weights has no valid time.",
      ["learnedTs"],
      NaN,
    ],
  ])("of %s is: %s", (id, reason, path, value) => {
    expect(reasonOf(id, setAt(facts(), path, value) as LiveFacts)).toBe(reason)
  })
})

/** What the note at the top of `checks.ts` tells whoever connects the checks to the bot. */
describe("the order limits of a run under a loss budget", () => {
  const now = NOW + 60_000
  /** Far away, so that only the limits under test are in the way. */
  const FAR = 100_000 * DOLLAR
  const wide = {
    ...DEFAULT_LIMITS,
    maxOrderContracts: 10_000,
    maxMarketLoss: FAR,
    maxOpenLoss: FAR,
    maxDailyLoss: FAR,
    maxTotalLoss: FAR,
    maxDrawdown: FAR,
  }
  /** $30 lost on earlier days and $20 won today: $40 of $50 are left. */
  const left = budgetLeft(acceptance(), books({ booked: -10 * DOLLAR }))
  const answer = (
    contracts: number,
    account: ReturnType<typeof openAccount>,
    limits: typeof wide
  ): ReturnType<typeof checkOrder> =>
    checkOrder(requestWith({ price: 5_000, qty: contracts * CONTRACT }), {
      now,
      spec: market(),
      quoteAgeMs: 0,
      account,
      orders: [],
      sentTimes: [],
      limits,
    })

  it("hold it inside the budget only with the fall from the best point as well", () => {
    expect(left).toBe(40 * DOLLAR)
    // A new run carries over what today has brought.
    const account = openAccount(500 * DOLLAR, {
      days: { [newYorkDay(now)]: 20 * DOLLAR },
    })
    const total = { ...wide, maxTotalLoss: left }
    // 90 contracts at 50 cents can lose $45 and the fees, which is more than is left.
    expect(answer(90, account, total)).toEqual({ ok: true })
    const both = { ...total, maxDrawdown: left }
    expect(answer(90, account, both).ok).toBe(false)
    expect(answer(70, account, both)).toEqual({ ok: true })
  })

  it("count what an earlier run left open", () => {
    const held = {
      ticker: "TEST-2",
      qty: 60 * CONTRACT,
      cost: 30 * DOLLAR,
      realized: 0,
      fees: 0,
    }
    const account = openAccount(500 * DOLLAR, { positions: { "TEST-2": held } })
    const limits = { ...wide, maxTotalLoss: left, maxDrawdown: left }
    // $30 are at risk already, so $15 more are too much and $5 are not.
    expect(answer(30, account, limits).ok).toBe(false)
    expect(answer(10, account, limits)).toEqual({ ok: true })
  })

  it("take the smaller order size of the two", () => {
    const { maxOrderContracts } = acceptance({ maxOrderContracts: 4 })
    const accepted = { ...wide, maxOrderContracts }
    const limits = combineLimits(accepted, DEFAULT_LIMITS)
    expect(limits.maxOrderContracts).toBe(4)
    const account = openAccount(500 * DOLLAR)
    expect(answer(4, account, limits)).toEqual({ ok: true })
    expect(answer(5, account, limits).ok).toBe(false)
  })
})
