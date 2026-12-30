import type { AccountResult, BacktestStats } from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import { DEFAULT_ACCOUNT, USUAL_OFFER } from "@ktrader/core/account"
import { runBacktest } from "@ktrader/core/sim/backtest"
import { summarize } from "@ktrader/core/sim/stats"
import { ruleWith } from "@ktrader/core/sim/testing"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { DOLLAR } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import { DAY, madeUpDays } from "./made-up"
import {
  limitsWords,
  moneyMeaning,
  monthlyProfit,
  profitOf,
  rangeWords,
  sizingWords,
  strategyOf,
  tradesADay,
  triesWords,
} from "./results"

const account = (changes: Partial<AccountResult> = {}): AccountResult => ({
  settings: DEFAULT_ACCOUNT,
  end: 1_240 * DOLLAR,
  lowest: 80 * DOLLAR,
  highest: 1_300 * DOLLAR,
  worstFall: 90 * DOLLAR,
  worstFallShare: 0.2,
  days: 60,
  tradingDays: 58,
  trades: 900,
  capped: 0,
  skipped: 0,
  fees: 40 * DOLLAR,
  monthlyGrowth: 2.52,
  byMonth: [],
  curve: [],
  range: null,
  ...changes,
})
const stats = (changes: Partial<BacktestStats> = {}): BacktestStats => ({
  ...summarize([]),
  trades: 900,
  days: 58,
  net: 230,
  margin: 110,
  ...changes,
})

describe("the strategy a result belongs to", () => {
  const second = STRATEGY_VERSIONS.find(({ id }) => id === "learned-odds@2")
  if (!second) throw new Error("the strategy is gone")

  it("is named with its version, whatever the size of its trades", () => {
    const named = { title: "Learned odds, version 2", note: "Every minute" }
    expect(strategyOf(second.rule)).toEqual({ ...named, version: second })
    const larger = {
      ...second.rule,
      size: { kind: "contracts", contracts: 77 },
    } as const
    expect(strategyOf(larger)).toMatchObject(named)
  })

  it("is the owner's own rule by its name, or a rule that nobody saved", () => {
    const rule = ruleWith({ cooldown: 45 })
    const saved = [
      { name: "Another", rule: ruleWith({ cooldown: 50 }) },
      { name: "Yes in the morning", rule },
    ]
    expect(strategyOf(rule, saved)).toEqual({
      title: "Yes in the morning",
      note: "Your own rule",
      version: null,
    })
    expect(strategyOf(rule)).toMatchObject({
      title: "A rule of your own",
      version: null,
    })
  })
})

describe("the money it made", () => {
  it("is what it ended with less what it started with, a month being 30 days", () => {
    expect(profitOf(account())).toBe(1_140 * DOLLAR)
    expect(monthlyProfit(account())).toBe(570 * DOLLAR)
    expect(monthlyProfit(account({ end: 40 * DOLLAR }))).toBe(-30 * DOLLAR)
    expect(monthlyProfit(account({ monthlyGrowth: null }))).toBeNull()
    expect(monthlyProfit(account({ days: 0 }))).toBeNull()
  })

  it("says how often it trades", () => {
    expect(tradesADay(900, 60)).toBe("15 a day")
    expect(tradesADay(75, 60)).toBe("1.3 a day")
    expect(tradesADay(24, 60)).toBe("0.4 a day")
    expect(tradesADay(90_000, 60)).toBe("1,500 a day")
    expect(tradesADay(5, 0)).toBeNull()
  })
})

describe("how sure the end is", () => {
  const range = {
    paths: 2_000,
    low: 64_200_000,
    middle: 1_100 * DOLLAR,
    high: 3_400 * DOLLAR,
    profitable: 0.931,
  }

  it("is said with the days drawn again", () => {
    expect(rangeWords(range, 58)).toBe(
      "We drew the days of this test again 2,000 times. In 9 of 10 reshuffled histories it ended between $64.20 and $3,400, and in the middle one at $1,100. It made money in 93 of 100."
    )
  })

  it("says all or none only when it was all or none", () => {
    const last = (profitable: number) =>
      rangeWords({ ...range, profitable }, 58)
        .split(" in ")
        .at(-1)
    expect(last(1)).toBe("100 of 100.")
    expect(last(0.9985)).toBe("more than 99 of 100.")
    expect(last(0.002)).toBe("fewer than 1 of 100.")
    expect(last(0)).toBe("0 of 100.")
  })

  it("says so when there are too few days", () => {
    expect(rangeWords(null, 1)).toMatch(/^It traded on 1 day, too few/)
    expect(rangeWords(null, 12)).toMatch(/^It traded on 12 days, too few/)
  })
})

describe("what the account could not buy", () => {
  it("is not mentioned when there was nothing", () => {
    expect(limitsWords(account())).toEqual([])
  })

  it("names the trades that were cut and the trades that were left out", () => {
    // No order has a largest size unless the owner sets one.
    const settings = { ...DEFAULT_ACCOUNT, mostContracts: 2_000 }
    expect(limitsWords(account({ settings, capped: 312, skipped: 4 }))).toEqual(
      [
        "312 of 900 trades were cut to 2,000 contracts, the largest order in the settings.",
        "4 trades were left out, because the account did not have the money for a hundredth of a contract.",
      ]
    )
    expect(limitsWords(account({ settings, capped: 1, skipped: 1 }))).toEqual([
      "1 of 900 trades was cut to 2,000 contracts, the largest order in the settings.",
      "1 trade was left out, because the account did not have the money for a hundredth of a contract.",
    ])
  })

  it("names the trades that were larger than the best price usually offers", () => {
    const settings = { ...DEFAULT_ACCOUNT, usualOffer: 2_000 }
    const words = (beyondOffer: number) =>
      limitsWords(account({ settings, beyondOffer }))
    expect(words(0)).toEqual([])
    expect(words(214)).toEqual([
      "214 of 900 trades (24%) were larger than the 2,000 contracts that the best price usually offers. This result fills them whole at one price. At the exchange the part above that costs more or does not fill.",
    ])
    expect(words(1)).toEqual([
      "1 of 900 trades (less than 1%) was larger than the 2,000 contracts that the best price usually offers. This result fills it whole at one price. At the exchange the part above that costs more or does not fill.",
    ])
    expect(words(899)[0]).toContain("899 of 900 trades (more than 99%) were")
    expect(words(900)[0]).toContain("900 of 900 trades (100%) were")
    // Nothing was counted: the settings ask for no count, or the result is from before there was one.
    const uncounted = { ...DEFAULT_ACCOUNT, usualOffer: null }
    expect(limitsWords(account({ settings: uncounted }))).toEqual([])
    expect(limitsWords(account({ beyondOffer: undefined }))).toEqual([])
  })

  it("speaks of large orders for a large account, and not for a small one", () => {
    const firstDay = Date.UTC(2026, 8, 7)
    const markets = madeUpDays({
      firstDay,
      days: 20,
      perDay: 32,
      knowing: 0.2,
    }).flat()
    const [first] = STRATEGY_VERSIONS
    if (!first) throw new Error("the catalog is empty")
    const with$ = (dollars: number): AccountResult => {
      const { account: result } = runBacktest({
        rule: first.rule,
        reaction: BOT_REACTION,
        dataset: {
          id: "made-up",
          version: "1",
          lockedFrom: firstDay + 90 * DAY,
        },
        markets,
        locked: false,
        tried: 1,
        account: { ...DEFAULT_ACCOUNT, start: dollars * DOLLAR },
      })
      if (!result) throw new Error("the run had no account")
      return result
    }
    const small = with$(10)
    expect(small.trades).toBeGreaterThan(50)
    expect(limitsWords(small)).toEqual([])

    const large = with$(1_000_000)
    const share = `${large.beyondOffer} of ${large.trades} trades`
    expect(large.beyondOffer).toBeGreaterThan(50)
    expect(limitsWords(large)).toEqual([
      expect.stringMatching(
        new RegExp(
          `^${share} \\((more than )?\\d+%\\) were larger than the ${USUAL_OFFER.toLocaleString("en-US")} contracts`
        )
      ),
    ])
  })
})

it("puts the size of a trade into words", () => {
  const words = (sizing: AccountResult["settings"]["money"]["sizing"]) =>
    sizingWords({
      ...DEFAULT_ACCOUNT,
      money: { ...DEFAULT_ACCOUNT.money, sizing },
    })
  expect(words({ kind: "kelly", fraction: 0.5 })).toBe(
    "half of the Kelly stake"
  )
  expect(words({ kind: "kelly", fraction: 0.25 })).toBe(
    "25% of the Kelly stake"
  )
  expect(words({ kind: "kelly", fraction: 0.125 })).toBe(
    "12.5% of the Kelly stake"
  )
  expect(words({ kind: "percent", percent: 7.5 })).toBe("7.5% of the account")
  expect(words({ kind: "dollars", dollars: 5 * DOLLAR })).toBe("$5")
  expect(words({ kind: "contracts", contracts: 1 })).toBe("1 contract")
})

describe("what the verdict means for money", () => {
  const up = account()
  const down = account({ end: 65 * DOLLAR })
  const meaning = (
    verdict: Parameters<typeof moneyMeaning>[0]["verdict"],
    money?: AccountResult,
    net = 230,
    bar?: Parameters<typeof moneyMeaning>[1]
  ) =>
    moneyMeaning(
      { verdict, account: money, all: stats({ net }), tried: 14 },
      bar
    )

  it("says for each verdict of a rule that made money how sure that is", () => {
    expect(meaning("promising", up)).toBe(
      "It made $1,140 on $100, more than luck explains after 14 tries."
    )
    expect(
      meaning("could_be_luck", up, 230, { clears: false, margin: 410 })
    ).toBe(
      "It made $1,140 on $100. After 14 tries a contract has to make $0.041 to be more than luck, and this rule made $0.023."
    )
    expect(meaning("too_few", up)).toBe(
      "It made $1,140 on $100 on 58 days with a trade, too few to expect the same again."
    )
  })

  it("does not put down to luck alone what clears the bar over the whole time", () => {
    // The words about the tries say the same of such a result: it is one half of the time that does not hold.
    const clears = { clears: true, margin: 210 }
    expect(meaning("could_be_luck", up, 230, clears)).toBe(
      "It made $1,140 on $100, more than luck explains after 14 tries over the whole time, but not in both halves of it, so it can still be luck."
    )
    expect(meaning("could_be_luck", undefined, 230, clears)).toBe(
      "On average it made $0.023 a contract, more than luck explains after 14 tries over the whole time, but not in both halves of it, so it can still be luck."
    )
    // Nobody said how high the bar is: a page without it, or a result whose error is not known.
    const plain =
      "It made $1,140 on $100, too little to rule luck out after 14 tries."
    expect(meaning("could_be_luck", up)).toBe(plain)
    expect(
      meaning("could_be_luck", up, 230, { clears: false, margin: null })
    ).toBe(plain)
    // No other verdict reads the bar.
    for (const verdict of ["promising", "too_few", "loses"] as const)
      expect(meaning(verdict, up, 230, clears)).toBe(meaning(verdict, up))
    // An account that lost on a rule that made money has its own sentence, whatever the bar says.
    expect(meaning("could_be_luck", down, 230, clears)).toBe(
      meaning("could_be_luck", down)
    )
  })

  it("says what a loss was", () => {
    expect(meaning("loses", down, -560)).toBe(
      "It lost $35 of $100. On average each contract lost $0.056 after fees."
    )
    expect(meaning("loses", account({ end: 100 * DOLLAR }), -560)).toMatch(
      /^It ended with the \$100 it started with\./
    )
  })

  it("says so when the account and the average contract disagree", () => {
    expect(meaning("loses", up, -10)).toBe(
      "The average contract lost money, and the account still ended $1,140 up, so the profit comes from how the trades were sized."
    )
    for (const verdict of ["promising", "could_be_luck"] as const)
      expect(meaning(verdict, down)).toBe(
        "It lost $35 of $100, although the average contract made money, so the loss comes from how the trades were sized."
      )
  })

  it("goes by one contract when no account traded", () => {
    expect(meaning("promising")).toBe(
      "On average it made $0.023 a contract, more than luck explains after 14 tries."
    )
    expect(meaning("loses", undefined, -560)).toBe(
      "On average it lost $0.056 a contract after fees."
    )
    expect(
      meaning("could_be_luck", account({ trades: 0 }), 230, {
        clears: false,
        margin: 410,
      })
    ).toBe(
      "On average it made $0.023 a contract. After 14 tries a contract has to make $0.041 to be more than luck."
    )
    expect(meaning("too_few")).toMatch(/on 58 days, too few/)
  })
})

describe("what the runs before ask of a result", () => {
  const bar = { tries: 2, errors: 2.24, margin: 246, clears: true }

  it("is a profit on one contract, in dollars", () => {
    expect(triesWords({ net: 300 }, bar, "promising")).toBe(
      "1 run came before this one. After 2 tries, a result has to make $0.025 a contract to be more than luck. This one does."
    )
    expect(
      triesWords({ net: 100 }, { ...bar, clears: false }, "could_be_luck")
    ).toMatch(/This one does not\.$/)
    expect(
      triesWords({ net: -100 }, { ...bar, clears: false }, "loses")
    ).toMatch(/This one lost money\.$/)
  })

  it("does not call a result more than luck that the verdict calls luck", () => {
    // High enough on average, and made in one half of the time only.
    expect(triesWords({ net: 300 }, bar, "could_be_luck")).toMatch(
      /This one does over the whole time, but not in both halves of it, so it can still be luck\.$/
    )
  })

  it("cannot be said after a single day", () => {
    expect(
      triesWords(
        { net: 100 },
        { tries: 1, errors: 1.96, margin: null, clears: false },
        "too_few"
      )
    ).toBe(
      "No run came before this one. A single day cannot say how much could be luck."
    )
  })
})
