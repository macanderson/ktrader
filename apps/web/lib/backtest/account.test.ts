import type { AccountSettings } from "@ktrader/core"
import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import { DEFAULT_EDGE } from "@ktrader/core/edge-track"
import type { MoneySizing } from "@ktrader/core/money"
import { DOLLAR } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import type { AccountDraft } from "./account"
import {
  accountDraft,
  checkAccount,
  FIRST_ACCOUNT,
  sameAccount,
} from "./account"

const accountOf = (draft: AccountDraft): AccountSettings => {
  const checked = checkAccount(draft)
  if (!checked.ok) throw new Error(JSON.stringify(checked.problems))
  return checked.account
}
const problemsOf = (changes: Partial<AccountDraft>) => {
  const checked = checkAccount({ ...FIRST_ACCOUNT, ...changes })
  return checked.ok ? null : checked.problems
}

describe("the money of a run", () => {
  it("opens with a hundred dollars, half of the Kelly stake that follows the measured edge, and no largest order", () => {
    expect(FIRST_ACCOUNT).toMatchObject({
      start: 100,
      sizing: "kelly",
      amounts: { kelly: 50 },
      mostContracts: null,
      // The numbers that a new account of the bot starts with.
      ...DEFAULT_EDGE,
    })
    expect(accountOf(FIRST_ACCOUNT)).toEqual(DEFAULT_ACCOUNT)
  })

  it.each<[AccountDraft["sizing"], number, MoneySizing]>([
    ["kelly", 25, { kind: "kelly", fraction: 0.25 }],
    ["percent", 7.5, { kind: "percent", percent: 7.5 }],
    ["dollars", 12.34, { kind: "dollars", dollars: 12_340_000 }],
    ["contracts", 40, { kind: "contracts", contracts: 40 }],
  ])("sizes by %s at %d the way the bot does", (sizing, amount, expected) => {
    const draft = {
      ...FIRST_ACCOUNT,
      sizing,
      amounts: { ...FIRST_ACCOUNT.amounts, [sizing]: amount },
    }
    const account = accountOf(draft)
    expect(account.money).toEqual({
      sizing: expected,
      minTrade: 0,
      maxTrade: null,
      edge: DEFAULT_EDGE,
    })
    // And back into the form it is what was typed.
    expect(accountDraft(account)).toMatchObject({
      sizing,
      amounts: { [sizing]: amount },
    })
  })

  it("keeps the starting money in whole cents", () => {
    expect(accountOf({ ...FIRST_ACCOUNT, start: 250.1 }).start).toBe(
      250.1 * DOLLAR
    )
    expect(accountOf({ ...FIRST_ACCOUNT, start: 0.29 }).start).toBe(290_000)
  })

  it("takes an empty largest order as no bound", () => {
    expect(
      accountOf({ ...FIRST_ACCOUNT, mostContracts: null }).mostContracts
    ).toBeNull()
  })

  it("takes a largest order in hundredths of a contract", () => {
    const largest = (mostContracts: number) =>
      accountOf({ ...FIRST_ACCOUNT, mostContracts }).mostContracts
    expect(largest(0.01)).toBe(0.01)
    // 0.29 times 100 is a little less than 29 to a computer.
    expect(largest(0.29)).toBe(0.29)
    expect(largest(2.505)).toBe(2.51)
    expect(largest(9_007_199_254.74)).toBe(9_007_199_254.74)
    expect(problemsOf({ mostContracts: 0.004 })?.mostContracts).toBe(
      "Enter at least 0.01."
    )
    // Where the dollars that it pays out can no longer be counted.
    expect(problemsOf({ mostContracts: 9_007_199_254.75 })?.mostContracts).toBe(
      "Enter at most 9,007,199,254.74."
    )
  })

  it("says what is wrong, field by field", () => {
    expect(problemsOf({ start: null, mostContracts: 0 })).toEqual({
      start: "Enter a number.",
      amount: null,
      mostContracts: "Enter at least 0.01.",
      priorOrders: null,
      halfLifeDays: null,
    })
    expect(problemsOf({ start: 0 })?.start).toBe("Enter at least $0.01.")
    // What was typed is no number, which is not the same as an empty field.
    expect(problemsOf({ start: Number.NaN })?.start).toBe("Enter a number.")
    expect(problemsOf({ mostContracts: Number.NaN })?.mostContracts).toBe(
      "Enter a number."
    )
    const typed = { priorOrders: Number.NaN, halfLifeDays: Number.NaN }
    expect(accountOf({ ...FIRST_ACCOUNT, ...typed, follows: false })).toEqual(
      accountOf({ ...FIRST_ACCOUNT, follows: false })
    )
    const amounts = { ...FIRST_ACCOUNT.amounts, kelly: 0, contracts: 0 }
    expect(problemsOf({ amounts })?.amount).toBe("Enter more than 0%.")
    expect(problemsOf({ amounts, sizing: "contracts" })?.amount).toBe(
      "Enter a whole number, 1 or more."
    )
    // Only the way that is picked counts.
    expect(problemsOf({ amounts, sizing: "percent" })).toBeNull()
  })

  it("takes any share of the Kelly stake above nothing, also more than the whole of it", () => {
    const kelly = (amount: number) => ({
      ...FIRST_ACCOUNT,
      sizing: "kelly" as const,
      amounts: { ...FIRST_ACCOUNT.amounts, kelly: amount },
    })
    expect(accountOf(kelly(100)).money.sizing).toEqual({
      kind: "kelly",
      fraction: 1,
    })
    expect(accountOf(kelly(250)).money.sizing).toEqual({
      kind: "kelly",
      fraction: 2.5,
    })
    expect(accountOf(kelly(0.5)).money.sizing).toEqual({
      kind: "kelly",
      fraction: 0.005,
    })
    // The form shows such a run again as it was typed.
    expect(accountDraft(accountOf(kelly(250))).amounts.kelly).toBe(250)
    for (const none of [0, -50, Infinity])
      expect(problemsOf(kelly(none))?.amount).toBe("Enter more than 0%.")
  })

  it("takes a share of the account up to all of it", () => {
    const share = (amount: number) => ({
      ...FIRST_ACCOUNT,
      sizing: "percent" as const,
      amounts: { ...FIRST_ACCOUNT.amounts, percent: amount },
    })
    expect(accountOf(share(100)).money.sizing).toEqual({
      kind: "percent",
      percent: 100,
    })
    // No trade can cost more than the account holds.
    for (const wrong of [0, 100.01, 250])
      expect(problemsOf(share(wrong))?.amount).toBe(
        "Enter more than 0% and up to 100%."
      )
  })

  it("takes any sum to start with that can be counted to the cent", () => {
    // Nine billion dollars are nine thousand million million millionths. Beyond that a number of them skips some.
    for (const start of [0.01, 1, 3.5, 1_000_000, 5e9, 9_007_199_254.74])
      expect(accountOf({ ...FIRST_ACCOUNT, start }).start).toBe(
        Math.round(start * 100) * 10_000
      )
    expect(problemsOf({ start: 9_007_199_254.75 })?.start).toBe(
      "Enter at most $9,007,199,254.74."
    )
    expect(problemsOf({ start: 0.004 })?.start).toBe("Enter at least $0.01.")
  })

  it("lets the stakes follow the measured edge as it was typed", () => {
    const typed = { ...FIRST_ACCOUNT, priorOrders: 200, halfLifeDays: 7 }
    const account = accountOf(typed)
    expect(account.money.edge).toEqual({
      follows: true,
      priorOrders: 200,
      halfLifeDays: 7,
    })
    // And back into the form it is what was typed.
    expect(accountDraft(account)).toEqual(typed)
    // The tests can count for nothing. A result has to count for a day at least.
    expect(problemsOf({ priorOrders: 0 })).toBeNull()
    expect(problemsOf({ priorOrders: -1, halfLifeDays: 0 })).toMatchObject({
      priorOrders: "Enter a whole number, 0 or more.",
      halfLifeDays: "Enter a whole number, 1 or more.",
    })
    // Nothing goes by the two numbers when no stake follows the edge.
    const wrong = { priorOrders: null, halfLifeDays: -3 }
    expect(problemsOf({ ...wrong, follows: false })).toBeNull()
    expect(problemsOf({ ...wrong, sizing: "percent" })).toBeNull()
    expect(problemsOf(wrong)?.priorOrders).toBe("Enter a number.")
  })

  it("knows when another run would make the same money", () => {
    const same = accountOf(FIRST_ACCOUNT)
    expect(sameAccount(DEFAULT_ACCOUNT, same)).toBe(true)
    expect(sameAccount(same, { ...same, start: 500 * DOLLAR })).toBe(false)
    expect(sameAccount(same, { ...same, mostContracts: 2_000 })).toBe(false)
    const other = accountOf({ ...FIRST_ACCOUNT, sizing: "percent" })
    expect(sameAccount(same, other)).toBe(false)
    const off = accountOf({ ...FIRST_ACCOUNT, follows: false })
    expect(sameAccount(same, off)).toBe(false)
    for (const slower of [{ priorOrders: 5_000 }, { halfLifeDays: 90 }]) {
      expect(
        sameAccount(same, accountOf({ ...FIRST_ACCOUNT, ...slower }))
      ).toBe(false)
      // Its numbers change nothing where no stake follows the edge.
      const draft = { ...FIRST_ACCOUNT, ...slower }
      expect(sameAccount(off, accountOf({ ...draft, follows: false }))).toBe(
        true
      )
      expect(
        sameAccount(other, accountOf({ ...draft, sizing: "percent" }))
      ).toBe(true)
    }
  })
})
