/**
 * A run that an older bot started keeps the sizes it had, through any change of the
 * bot. So what an absent field of `SizeChoices` means is held here to the way that
 * bot sized a trade.
 */
import { describe, expect, it } from "vitest"

import { checksumLike } from "./bot"
import type { BotMoney, SizeChoices, StakeCase } from "./money"
import {
  DEFAULT_MONEY,
  hasOldSizes,
  NEW_RUN_SIZES,
  ruleSizer,
  stakeQty,
} from "./money"
import type { Rule } from "./rule"
import { ruleWith } from "./sim/testing"
import { CONTRACT, DOLLAR } from "./units"
import type { Micros, Qty } from "./units"

const AS_BEFORE: SizeChoices = {}

/** How the bot sized a trade until 30 December 2026, copied from it. This copy never changes. */
function sizeBefore(
  { sizing, minTrade, maxTrade }: BotMoney,
  worth: Micros,
  { each, kelly, held }: StakeCase
): Qty {
  const buys = (stake: number): number => Math.floor(stake / each + 1e-9)
  const wanted =
    sizing.kind === "contracts"
      ? sizing.contracts
      : sizing.kind === "dollars"
        ? buys(sizing.dollars)
        : sizing.kind === "percent"
          ? buys((worth * sizing.percent) / 100)
          : buys(kelly * sizing.fraction * worth - (held ?? 0))
  const least = Math.ceil(minTrade / each - 1e-9)
  const most = maxTrade === null ? Infinity : buys(maxTrade)
  const contracts = Math.min(Math.max(wanted, least), most)
  return contracts >= 1 ? contracts * CONTRACT : 0
}

const SIZINGS: BotMoney["sizing"][] = [
  ...[1, 10, 333].map((contracts) => ({
    kind: "contracts" as const,
    contracts,
  })),
  ...[0.5, 25].map((dollars) => ({
    kind: "dollars" as const,
    dollars: dollars * DOLLAR,
  })),
  ...[0.5, 2, 100].map((percent) => ({ kind: "percent" as const, percent })),
  ...[0.25, 0.5, 1].map((fraction) => ({ kind: "kelly" as const, fraction })),
]

const every = <T>(lists: { [K in keyof T]: readonly T[K][] }): T[] =>
  (Object.keys(lists) as (keyof T)[]).reduce<Partial<T>[]>(
    (found, key) =>
      found.flatMap((one) =>
        lists[key].map((value) => ({ ...one, [key]: value }))
      ),
    [{}]
  ) as T[]

const CASES = every<{
  sizing: BotMoney["sizing"]
  minTrade: Micros
  maxTrade: Micros | null
  worth: Micros
  each: number
  kelly: number
  held: Micros | null
}>({
  sizing: SIZINGS,
  minTrade: [0, DOLLAR, 10 * DOLLAR],
  maxTrade: [null, 0.6 * DOLLAR, 25 * DOLLAR, 250 * DOLLAR],
  worth: [5 * DOLLAR, 137.43 * DOLLAR, 1_000 * DOLLAR, 84_213.55 * DOLLAR],
  each: [10_700, 517_500, 733_333.3, 990_700],
  kelly: [0, 0.013, 0.24, 0.8],
  held: [null, 3.25 * DOLLAR, 400 * DOLLAR],
})

describe("the size choices of a run", () => {
  it("size a trade the way the older bot did while none is written down", () => {
    const different = CASES.filter(
      ({ sizing, minTrade, maxTrade, worth, each, kelly, held }) => {
        const money = { ...DEFAULT_MONEY, sizing, minTrade, maxTrade }
        const trade = { each, eachAtMost: each * 1.2, kelly, held }
        return (
          stakeQty(money, worth, trade, { edge: 0.4 }, AS_BEFORE) !==
          sizeBefore(money, worth, trade)
        )
      }
    )
    expect(different).toEqual([])
  })

  const KELLY: BotMoney = {
    ...DEFAULT_MONEY,
    sizing: { kind: "kelly", fraction: 0.5 },
    minTrade: 0,
    maxTrade: null,
  }
  const TRADE: StakeCase = {
    each: 517_500,
    eachAtMost: 616_800,
    kelly: 0.2,
    held: null,
  }
  const contracts = (
    sizes: SizeChoices,
    money: Partial<BotMoney> = {},
    worth = 1_000 * DOLLAR
  ): number =>
    stakeQty({ ...KELLY, ...money }, worth, TRADE, { edge: 0.4 }, sizes) /
    CONTRACT

  it.each<[keyof SizeChoices, Partial<BotMoney>, number, number]>([
    // $100 buy 193.23 contracts at 51.75 cents.
    ["hundredths", {}, 193, 193.23],
    // $40 of them.
    ["followsEdge", {}, 193, 77],
    // $50 buy 96 at the price that the rule saw, and 81 at the most that the order may pay.
    ["boundAtLimit", { maxTrade: 50 * DOLLAR }, 96, 81],
  ])("change nothing but their own: %s", (choice, money, before, after) => {
    expect(contracts(AS_BEFORE, money)).toBe(before)
    expect(contracts({ [choice]: true }, money)).toBe(after)
  })

  it("buy nothing with a stake below one contract while hundredths are not written down", () => {
    expect(contracts(AS_BEFORE, {}, 5 * DOLLAR)).toBe(0)
    expect(contracts({ hundredths: true }, {}, 5 * DOLLAR)).toBe(0.96)
    expect(contracts({ hundredths: true }, {}, 0.01 * DOLLAR)).toBe(0.01)
  })

  // The names are those that the older bot gave to these rules: it froze them with its runs. A name
  // that differs makes the bot hold what the run has and buy nothing more.
  it.each<[string, Rule["size"], string, string]>([
    [
      "$25",
      { kind: "dollars", dollars: 25 },
      "r1-16cfc5e7c8217d13d61cd3e4faa8",
      "r2-1478263b56ebbd05426c09c36cc2",
    ],
    [
      "half of the Kelly stake, $100 at most",
      { kind: "kelly", fraction: 0.5, bankroll: 1_000, cap: 100 },
      "r1-07afe591e69c3c0742595989690a",
      "r2-10273d620e5305030a597d1702ed",
    ],
    [
      "7 contracts",
      { kind: "contracts", contracts: 7 },
      "r1-1317198afc2adf05ab408a7ef764",
      "r2-15da87230cb57508ef135c395dfc",
    ],
  ])(
    "keep the frozen names of a rule that names its size itself: %s",
    (_name, size, r1, r2) => {
      const rule = ruleWith({ size })
      const sizeOf = ruleSizer(AS_BEFORE)
      expect(checksumLike("r1-", rule, sizeOf)).toBe(r1)
      expect(checksumLike("r2-", rule, sizeOf)).toBe(r2)
      // A number of contracts is the same number either way.
      const isSame = size.kind === "contracts"
      const mine = checksumLike("r2-", rule, ruleSizer(NEW_RUN_SIZES))
      expect(mine === r2).toBe(isSame)
      expect(checksumLike("r2-", rule)).toBe(mine)
    }
  )

  it("are all written down for a new run, and one that is missing makes it an old one", () => {
    const both = { isSet: true, isReal: true }
    for (const run of [both, { isSet: false, isReal: false }]) {
      expect(hasOldSizes(NEW_RUN_SIZES, run)).toBe(false)
      expect(hasOldSizes(AS_BEFORE, run)).toBe(true)
    }
    for (const choice of Object.keys(NEW_RUN_SIZES)) {
      const without = { ...NEW_RUN_SIZES, [choice]: undefined }
      expect(hasOldSizes(without, both)).toBe(true)
      // A run of one strategy shares its stake with nobody.
      expect(hasOldSizes(without, { ...both, isSet: false })).toBe(
        choice !== "oneStake"
      )
      // Nobody trades by hand on a paper account.
      expect(hasOldSizes(without, { ...both, isReal: false })).toBe(
        choice !== "ownOnly"
      )
    }
  })
})
