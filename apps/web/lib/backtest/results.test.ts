import type { AccountEdge, AccountResult, BacktestStats } from "@ktrader/core"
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
  bidsWords,
  edgeWords,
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
  orders: 900,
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

  it("names the orders that were cut and the orders that were left out", () => {
    // No order has a largest size unless the owner sets one.
    const settings = { ...DEFAULT_ACCOUNT, mostContracts: 2_000 }
    expect(limitsWords(account({ settings, capped: 312, skipped: 4 }))).toEqual(
      [
        "312 of 900 orders were cut to 2,000 contracts, the largest order in the settings.",
        "4 orders were left out, because the account did not have the money for a hundredth of a contract.",
      ]
    )
    expect(limitsWords(account({ settings, capped: 1, skipped: 1 }))).toEqual([
      "1 of 900 orders was cut to 2,000 contracts, the largest order in the settings.",
      "1 order was left out, because the account did not have the money for a hundredth of a contract.",
    ])
    // A largest order can be a part of a contract.
    const small = { ...DEFAULT_ACCOUNT, mostContracts: 0.5 }
    expect(limitsWords(account({ settings: small, capped: 2 }))).toEqual([
      "2 of 900 orders were cut to 0.50 contracts, the largest order in the settings.",
    ])
  })

  it("names the smallest trade where the settings have one", () => {
    const { money } = DEFAULT_ACCOUNT
    const settings = {
      ...DEFAULT_ACCOUNT,
      money: { ...money, minTrade: 5 * DOLLAR },
    }
    const words = (skipped: number) =>
      limitsWords(account({ settings, skipped }))
    expect(words(4)).toEqual([
      "4 orders were left out, because what was left of them was less than the smallest trade in the settings.",
    ])
    expect(words(1)).toEqual([
      "1 order was left out, because what was left of it was less than the smallest trade in the settings.",
    ])
  })

  it("names the orders that were larger than the best price usually offers", () => {
    const settings = { ...DEFAULT_ACCOUNT, usualOffer: 2_000 }
    const words = (beyondOffer: number) =>
      limitsWords(account({ settings, beyondOffer }))
    expect(words(0)).toEqual([])
    expect(words(214)).toEqual([
      "214 of 900 orders (24%) were larger than the 2,000 contracts that the best price usually offers. This result fills them whole at one price. At the exchange the part above that costs more or does not fill.",
    ])
    expect(words(1)).toEqual([
      "1 of 900 orders (less than 1%) was larger than the 2,000 contracts that the best price usually offers. This result fills it whole at one price. At the exchange the part above that costs more or does not fill.",
    ])
    expect(words(899)[0]).toContain("899 of 900 orders (more than 99%) were")
    expect(words(900)[0]).toContain("900 of 900 orders (100%) were")
    // Nothing was counted: the settings ask for no count, or the result is from before there was one.
    const uncounted = { ...DEFAULT_ACCOUNT, usualOffer: null }
    expect(limitsWords(account({ settings: uncounted }))).toEqual([])
    expect(limitsWords(account({ beyondOffer: undefined }))).toEqual([])
  })

  it("names the orders for which the order books did not offer enough", () => {
    expect(limitsWords(account({ cutToBook: 0 }))).toEqual([])
    expect(limitsWords(account({ cutToBook: 214 }))).toEqual([
      "214 of 900 orders were made smaller, because the order books offered no more at the price of the signal when the bot looked at them.",
    ])
  })

  /** What the engine makes of a strategy and that many dollars, on made-up days. */
  const traded = (id: string, dollars: number): AccountResult => {
    const firstDay = Date.UTC(2026, 8, 7)
    const version = STRATEGY_VERSIONS.find((one) => one.id === id)
    if (!version) throw new Error(`the strategy ${id} is gone`)
    const { account: result } = runBacktest({
      rule: version.rule,
      reaction: BOT_REACTION,
      dataset: {
        id: "made-up",
        version: "1",
        lockedFrom: firstDay + 90 * DAY,
      },
      markets: madeUpDays({
        firstDay,
        days: 20,
        perDay: 32,
        knowing: 0.2,
      }).flat(),
      locked: false,
      tried: 1,
      account: { ...DEFAULT_ACCOUNT, start: dollars * DOLLAR },
    })
    if (!result) throw new Error("the run had no account")
    return result
  }

  it("speaks of large orders for a large account, and not for a small one", () => {
    const small = traded("learned-odds@1", 10)
    expect(small.trades).toBeGreaterThan(50)
    expect(limitsWords(small)).toEqual([])

    const large = traded("learned-odds@1", 1_000_000)
    const share = `${large.beyondOffer} of ${large.orders} orders`
    expect(large.beyondOffer).toBeGreaterThan(50)
    expect(limitsWords(large)).toEqual([
      expect.stringMatching(
        new RegExp(
          `^${share} \\((more than )?\\d+%\\) were larger than the ${USUAL_OFFER.toLocaleString("en-US")} contracts`
        )
      ),
    ])
  })

  it("never names a part that is larger than its whole for a strategy that buys in turns", () => {
    const large = traded("learned-odds@2", 1_000_000)
    const { orders = 0, beyondOffer = 0, trades } = large
    // More orders were too large than there were trades, and once the page set the one against the other.
    expect(beyondOffer).toBeGreaterThan(trades)
    expect(orders).toBeGreaterThanOrEqual(beyondOffer)
    const said = (count: number): string => count.toLocaleString("en-US")
    const [words = ""] = limitsWords(large)
    expect(words).toContain(
      `${said(beyondOffer)} of ${said(orders)} orders in ${said(trades)} trades (`
    )
    const share = Number(/\((?:more than )?(\d+)%\)/.exec(words)?.[1])
    expect(share).toBeGreaterThan(0)
    expect(share).toBeLessThanOrEqual(100)
  })

  it("sets orders against orders for a rule that buys in turns, and names its trades", () => {
    const settings = {
      ...DEFAULT_ACCOUNT,
      mostContracts: 9_000,
      usualOffer: 2_000,
    }
    const turns = { settings, trades: 1_200, orders: 9_600 }
    const counts = { capped: 40, trimmed: 7, beyondOffer: 6_400 }
    expect(limitsWords(account({ ...turns, ...counts }))).toEqual([
      "40 of 9,600 orders in 1,200 trades were cut to 9,000 contracts, the largest order in the settings.",
      "7 of 9,600 orders in 1,200 trades were made smaller, because the account did not have the money for all of the stake.",
      expect.stringMatching(
        /^6,400 of 9,600 orders in 1,200 trades \(67%\) were larger than the 2,000 contracts that/
      ),
    ])
  })

  it("names no whole for a result from before the orders were counted", () => {
    const settings = {
      ...DEFAULT_ACCOUNT,
      mostContracts: 9_000,
      usualOffer: 2_000,
    }
    const old = { settings, orders: undefined, capped: 40, beyondOffer: 1 }
    expect(limitsWords(account(old))).toEqual([
      "40 orders were cut to 9,000 contracts, the largest order in the settings.",
      expect.stringMatching(
        /^1 order was larger than the 2,000 contracts that the best price usually offers\. This result fills it whole/
      ),
    ])
  })

  it("names the orders that the cash made smaller", () => {
    expect(limitsWords(account({ trimmed: 40 }))).toEqual([
      "40 of 900 orders were made smaller, because the account did not have the money for all of the stake.",
    ])
  })

  it("says why an order had no size at all", () => {
    expect(limitsWords(account({ unstaked: 5 }))).toEqual([
      "5 orders were left out, because the odds did not beat the price with its fee, and then a size by the edge is nothing.",
    ])
    const sizing = { kind: "dollars", dollars: 2_000 } as const
    const settings = {
      ...DEFAULT_ACCOUNT,
      money: { ...DEFAULT_ACCOUNT.money, sizing },
    }
    expect(limitsWords(account({ settings, unstaked: 1 }))).toEqual([
      "1 order was left out, because the money in each trade does not pay for a hundredth of a contract.",
    ])
  })

  it("names the orders that came too late", () => {
    expect(limitsWords(account({ missed: 31 }))).toEqual([
      "31 orders bought nothing, because the price had gone past their limit by the time they arrived.",
    ])
    expect(limitsWords(account({ missed: 1 }))).toEqual([
      "1 order bought nothing, because the price had gone past its limit by the time it arrived.",
    ])
  })
})

describe("how the stakes followed the measured edge", () => {
  const words = (lowest: number, share: number, trades = 900) => {
    const reading: AccountEdge["reading"] = {
      share,
      measured: share,
      orders: 640,
      contracts: 9_000,
      expected: 90 * DOLLAR,
      made: 70 * DOLLAR,
    }
    return edgeWords(account({ edge: { lowest, reading }, trades }))
  }

  it("says how small the stakes got, and where they were at the end", () => {
    expect(words(0.341, 0.822)).toBe(
      "Stakes followed the measured edge, as the bot's do. The smallest was 34% of the full stake, and at the end of the test they were at 82% of the full stake."
    )
    expect(words(0.9, 1)).toBe(
      "Stakes followed the measured edge, as the bot's do. The smallest was 90% of the full stake, and at the end of the test stakes were full again."
    )
    expect(words(0, 0.4)).toBe(
      "Stakes followed the measured edge, as the bot's do. At the lowest point a signal bought only a hundredth of a contract, and at the end of the test they were at 40% of the full stake."
    )
    expect(words(0, 0)).toBe(
      "Stakes followed the measured edge, as the bot's do. At the lowest point a signal bought only a hundredth of a contract, and at the end of the test that was still so."
    )
  })

  it("says so when no stake had to be smaller", () => {
    expect(words(1, 1)).toBe(
      "Stakes followed the measured edge, as the bot's do. The trades brought in enough of it for the full stake each time."
    )
  })

  it("is not mentioned when nothing followed it, or nothing was traded", () => {
    expect(edgeWords(account())).toBeNull()
    expect(words(1, 1, 0)).toBeNull()
  })
})

describe("what became of the bids of a rule that bids first", () => {
  const rule = ruleWith({
    order: { kind: "take", maxSlippage: 10, bidFirst: 5 },
  })
  const waits =
    "Each turn first waits at the best bid for 5 seconds, and then buys the rest at once."

  it("counts the ones that filled", () => {
    const bids = { sent: 1_204, filled: 312, unseen: 0 }
    expect(bidsWords({ rule, bids })).toBe(`${waits} 312 of 1,204 bids filled.`)
    expect(bidsWords({ rule, bids: { ...bids, unseen: 40 } })).toBe(
      `${waits} 312 of 1,204 bids filled. For 40 more this data cannot say, and they count as not filled.`
    )
  })

  it("says where a bid below the offer waits", () => {
    const below = ruleWith({
      order: {
        kind: "take",
        maxSlippage: 10,
        bidFirst: 5,
        bidAt: "below_offer",
      },
    })
    const bids = { sent: 1_204, filled: 312, unseen: 0 }
    expect(bidsWords({ rule: below, bids })).toBe(
      "Each turn first waits one price step below the offer for 5 seconds, and then buys the rest at once. 312 of 1,204 bids filled."
    )
  })

  it("says so when the data shows none of them", () => {
    const bids = { sent: 1_204, filled: 0, unseen: 1_204 }
    expect(bidsWords({ rule, bids })).toBe(
      `${waits} The prices in this data are too far apart to show whether such a bid filled, so the test counts every one as not filled. What a filled bid saves is not in this result.`
    )
  })

  it("is not mentioned for a rule that sent none", () => {
    expect(bidsWords({ rule: ruleWith() })).toBeNull()
    const none = { sent: 0, filled: 0, unseen: 0 }
    expect(bidsWords({ rule, bids: none })).toBeNull()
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
    // Too few days say nothing about the next ones, but what they lost was lost.
    expect(meaning("too_few", undefined, -560)).toMatch(
      /^On average it lost \$0\.056 a contract on \d+ days, too few to expect the same again\.$/
    )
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
