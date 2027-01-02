import type { BacktestStats } from "@ktrader/core"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { trendOf } from "@ktrader/core/strategy/trend"
import { DOLLAR } from "@ktrader/core/units"
import { describe, expect, it } from "vitest"

import type { OnCoin, StrategyRow, Traded } from "@/app/strategies/load"

import {
  backtestWords,
  comparedSide,
  compareWords,
  comparisons,
  isFollowed,
  kScoreWords,
  moneyWords,
  nightLacks,
  noScoresWords,
  scoresOf,
  resultLines,
  testAddress,
  testOf,
  testWords,
} from "./words"

const OCT_5 = Date.UTC(2026, 9, 5, 16)
const DEC_5 = Date.UTC(2026, 11, 5, 17)

const stats = (more: Partial<BacktestStats> = {}): BacktestStats => ({
  trades: 600,
  markets: 600,
  days: 60,
  net: 230,
  margin: 110,
  t: 4,
  winRate: 0.62,
  avgPaid: 5_900,
  pnl: 13.8 * DOLLAR,
  fees: DOLLAR,
  maxDrawdown: DOLLAR,
  worstDay: -DOLLAR,
  bestDay: DOLLAR,
  ...more,
})

const traded = (each: BacktestStats): Traded => ({
  each,
  tradesADay: null,
  recent: [],
  weeks: [],
})

const followed = (more?: Partial<BacktestStats>): OnCoin["followed"] => ({
  stats: stats(more),
  from: OCT_5,
  through: DEC_5,
  tradesADay: 9.8,
  recent: [],
  weeks: [],
  trend: trendOf([], DEC_5),
})

/** What a strategy did on Bitcoin's contracts. */
const bitcoin = (more: Partial<OnCoin> = {}): OnCoin => ({
  series: "KXBTC15M",
  name: "Bitcoin",
  followed: null,
  traded: { paper: null, real: null },
  ...more,
})

const ether = (more: Partial<OnCoin> = {}): OnCoin =>
  bitcoin({ series: "KXETH15M", name: "Ethereum", ...more })

/** `marketName` of what a ladder rule trades. */
const HOURLY = "Bitcoin, hourly levels, last 15 minutes"
const hourly = (more: Partial<OnCoin> = {}): OnCoin =>
  bitcoin({ series: "KXBTCD", name: HOURLY, ...more })

const row = (more: Partial<StrategyRow> = {}): StrategyRow => ({
  ref: "version:learned-odds@2",
  title: "Learned odds 2: every minute",
  isDeleted: false,
  name: "Every minute",
  note: null,
  rule: EVERY_MINUTE,
  coins: [],
  nightly: [],
  backtested: null,
  assigned: [],
  trading: [],
  duty: [],
  stakes: [],
  ...more,
})

const backtested = (
  more?: Partial<BacktestStats>
): NonNullable<StrategyRow["backtested"]> => ({
  count: 2,
  id: "trial",
  datasetId: "sample",
  series: null,
  market: null,
  ts: DEC_5,
  rule: EVERY_MINUTE,
  stats: stats(more),
  tradesADay: null,
  account: null,
})

/** The same backtest, run on Ethereum's prices. */
const onEther = (
  more?: Partial<BacktestStats>
): NonNullable<StrategyRow["backtested"]> => ({
  ...backtested(more),
  datasetId: "eth-15m",
  series: "KXETH15M",
  market: "Ethereum",
})

describe("what the tests say", () => {
  it("is in dollars, with the coin, the range in words and the days it covers", () => {
    expect(testWords(row({ coins: [bitcoin({ followed: followed() })] }))).toBe(
      "From Oct 5 to Dec 5 its test on Bitcoin made $0.023 on each contract after fees, going by 60 days with a trade. The true average is most likely between $0.012 and $0.034."
    )
  })

  it("is about the first coin with a trade, whatever came before it", () => {
    const quiet = bitcoin({ followed: followed({ trades: 0 }) })
    const busy = ether({ followed: followed({ net: 120, days: 12 }) })
    expect(testWords(row({ coins: [quiet, busy] }))).toBe(
      "From Oct 5 to Dec 5 its test on Ethereum made $0.012 on each contract after fees, going by 12 days with a trade. The true average is most likely between $0.001 and $0.023."
    )
  })

  it("calls a loss a loss", () => {
    const words = testWords(
      row({ coins: [bitcoin({ followed: followed({ net: -560 }) })] })
    )
    expect(words).toContain("lost $0.056 on each contract")
    expect(words).toContain("between a loss of $0.067 and a loss of $0.045")
  })

  it("claims no range from one day", () => {
    expect(
      testWords(row({ backtested: backtested({ days: 1, margin: 10_000 }) }))
    ).toBe(
      "The newest of its 2 backtests, on Dec 5, made $0.023 on each contract after fees, going by 1 day with a trade. One day cannot say how far off that is."
    )
    expect(
      testWords(row({ backtested: backtested({ days: 2, margin: 10_000 }) }))
    ).toContain(
      "going by 2 days with a trade. 2 days cannot say how far off that is."
    )
    expect(
      testWords(row({ backtested: { ...backtested(), count: 1 } }))
    ).toContain("Its backtest on Dec 5 made $0.023 on each contract")
  })

  it("says whose prices a backtest ran with", () => {
    expect(testWords(row({ backtested: onEther() }))).toContain(
      "The newest of its 2 backtests, on Dec 5 with the prices of Ethereum, made $0.023 on each contract"
    )
    expect(
      testWords(row({ backtested: { ...onEther(), count: 1 } }))
    ).toContain(
      "Its backtest on Dec 5 with the prices of Ethereum made $0.023 on each contract"
    )
  })

  it("says when there is none yet, and what to do", () => {
    expect(testWords(row())).toContain(
      "No test of the last weeks yet. The scheduled jobs work them out"
    )
    expect(testWords(row({ ref: "saved:one" }))).toBe(
      "No saved test yet. Test it on the Backtest page."
    )
    const quiet = followed({ trades: 0 })
    expect(testWords(row({ coins: [bitcoin({ followed: quiet })] }))).toBe(
      "No trade in its test since Oct 5."
    )
    // The coin that was followed for longest says since when.
    const later = quiet && { ...quiet, from: DEC_5 }
    expect(
      testWords(
        row({
          coins: [bitcoin({ followed: later }), ether({ followed: quiet })],
        })
      )
    ).toBe("No trade in its test since Oct 5.")
    expect(testWords(row({ backtested: backtested({ trades: 0 }) }))).toBe(
      "Its newest backtest ended without a trade."
    )
  })

  it("says why a strategy without a test cannot be tested", () => {
    const problem = "This data does not say how large orders were."
    const nightly = [
      {
        series: "KXBTC15M",
        market: "Bitcoin",
        line: { ts: DEC_5, problem },
      },
    ]
    expect(testWords(row({ nightly }))).toBe(`No test. ${problem}`)
    // A test that there is stands before it.
    expect(testWords(row({ nightly, backtested: backtested() }))).toContain(
      "The newest of its 2 backtests"
    )
  })

  it("promises no test to a strategy that never gets one, and says why", () => {
    const why = "The saved days do not say how large orders were."
    const never = row({ neverTested: why })
    expect(testWords(never)).toBe(`No test. ${why}`)
    expect(noScoresWords(never)).toBe(`K scores: none. ${why}`)
    expect(nightLacks(null, why)).toBe(why)
    // Nor does the line on the bots that trade it, which stands in the same block.
    const coins = [
      bitcoin({ traded: { paper: traded(stats({ trades: 30 })), real: null } }),
    ]
    expect(comparisons({ ...never, coins })).toEqual([
      "There is no test on Bitcoin to hold the bots against.",
    ])
    // A saved day whose night is still to come changes nothing.
    const line = { series: "KXBTC15M", market: "Bitcoin", line: null }
    expect(testWords({ ...never, nightly: [line] })).toBe(`No test. ${why}`)
    // Somebody can test it on finer days by hand.
    expect(testWords({ ...never, backtested: backtested() })).toContain(
      "The newest of its 2 backtests"
    )
    // One that gets a test still waits for it.
    expect(testWords(row({ neverTested: null }))).toContain(
      "No test of the last weeks yet."
    )
  })

  it("takes the days that were followed before a backtest", () => {
    const coin = bitcoin({ followed: followed() })
    expect(testOf(coin, backtested())?.kind).toBe("followed")
    const quiet = bitcoin({ followed: followed({ trades: 0 }) })
    expect(testOf(quiet, backtested())?.kind).toBe("backtest")
    expect(testOf(quiet, null)).toBeNull()
    expect(testOf(bitcoin(), backtested({ trades: 0 }))).toBeNull()
  })

  it("holds a backtest against the coin whose prices it ran with, and no other", () => {
    expect(testOf(ether(), onEther())?.kind).toBe("backtest")
    expect(testOf(bitcoin(), onEther())).toBeNull()
    // Made-up days name no coin, so they stand for any.
    expect(testOf(bitcoin(), backtested())?.kind).toBe("backtest")
    expect(testOf(ether(), backtested())?.kind).toBe("backtest")
  })

  it("lists the backtests without a sign that needs explaining", () => {
    expect(backtestWords(backtested())).toBe(
      "2 backtests, the newest on Dec 5: $0.023 a contract after fees, between $0.012 and $0.034."
    )
    expect(backtestWords(onEther())).toBe(
      "2 backtests, the newest on Dec 5 with the prices of Ethereum: $0.023 a contract after fees, between $0.012 and $0.034."
    )
    expect(backtestWords({ ...backtested({ trades: 0 }), count: 1 })).toBe(
      "1 backtest, the newest on Dec 5: no trades."
    )
    expect(backtestWords(null)).toBeNull()
  })
})

it("says what a sum of money became, when the run worked it out", () => {
  const account = { start: 100 * DOLLAR, end: 1_240 * DOLLAR, days: 180 }
  expect(moneyWords(row({ backtested: { ...backtested(), account } }))).toEqual(
    {
      became: "$100 became $1,240 in 180 days",
      where: "in the newest backtest, with the trade size picked there",
    }
  )
  expect(
    moneyWords(row({ backtested: { ...onEther(), account } }))?.where
  ).toBe(
    "in the newest backtest with the prices of Ethereum, with the trade size picked there"
  )
  expect(moneyWords(row({ backtested: backtested() }))).toBeNull()
  expect(moneyWords(row())).toBeNull()
})

describe("the lines of the table", () => {
  const live = (more: Partial<BacktestStats> = {}) =>
    traded(stats({ trades: 80, days: 9, margin: 300, ...more }))

  it("names the coin on every line: its test, then what bots traded there", () => {
    const lines = resultLines(
      row({
        coins: [
          bitcoin({
            followed: followed(),
            traded: { paper: live({ net: 100 }), real: live({ net: 50 }) },
          }),
          ether({
            followed: followed({ net: -40 }),
            traded: { paper: null, real: live({ net: -90 }) },
          }),
          bitcoin({
            series: "KXSOL15M",
            name: "Solana",
            followed: followed({ net: 10 }),
          }),
        ],
        // Followed days are the test, so the backtest gets no line.
        backtested: backtested(),
      })
    )
    expect(lines.map(({ name, stats: { net } }) => [name, net])).toEqual([
      ["Bitcoin test", 230],
      ["Bitcoin on paper", 100],
      ["Bitcoin with real money", 50],
      ["Ethereum test", -40],
      ["Ethereum with real money", -90],
      ["Solana test", 10],
    ])
    expect(new Set(lines.map(({ key }) => key)).size).toBe(lines.length)
    expect(lines[0]?.tradesADay).toBe(9.8)
  })

  it("leaves out what has no trade with a result", () => {
    expect(resultLines(row())).toEqual([])
    expect(
      resultLines(
        row({
          coins: [
            bitcoin({
              followed: followed({ trades: 0 }),
              traded: { paper: live({ trades: 0 }), real: null },
            }),
          ],
        })
      )
    ).toEqual([])
  })

  it("begins with the newest backtest for a strategy that nobody followed", () => {
    const coins = [bitcoin({ traded: { paper: live(), real: null } })]
    const own = row({ ref: "saved:one", coins, backtested: backtested() })
    expect(isFollowed(own)).toBe(false)
    expect(resultLines(own).map(({ name }) => name)).toEqual([
      "Backtest",
      "Bitcoin on paper",
    ])
    expect(
      resultLines(row({ coins, backtested: onEther() })).map(({ name }) => name)
    ).toEqual(["Ethereum backtest", "Bitcoin on paper"])
    expect(
      isFollowed(row({ coins: [bitcoin({ followed: followed() })] }))
    ).toBe(true)
  })
})

describe("the bots against the test", () => {
  const live = (more: Partial<BacktestStats>) =>
    traded(stats({ trades: 80, days: 9, margin: 300, ...more }))

  it("needs a test, then trades, then enough of them", () => {
    expect(comparisons(row())).toEqual([
      "There is no test to hold the bots against.",
    ])
    expect(
      comparisons(row({ coins: [bitcoin({ followed: followed() })] }))
    ).toEqual([
      "No trade of a bot has a result yet, so there is nothing to compare with the test.",
    ])
    expect(comparisons(row({ backtested: backtested() }))[0]).toContain(
      "nothing to compare"
    )
    expect(
      comparisons(
        row({
          coins: [
            bitcoin({
              followed: followed(),
              traded: { paper: live({ trades: 1, days: 1 }), real: null },
            }),
          ],
        })
      )
    ).toEqual([
      "Too few paper trades on Bitcoin to compare with the test: 1 trade on 1 day so far. It takes 30 trades on 5 days.",
    ])
    expect(
      comparisons(
        row({
          coins: [bitcoin({ traded: { paper: live({}), real: null } })],
          backtested: backtested({ days: 2 }),
        })
      )[0]
    ).toContain(
      "The test on Bitcoin is too short to compare with: 600 trades on 2 days."
    )
  })

  it("says in line, behind or ahead, with the coin and the difference in dollars", () => {
    const against = (net: number): string[] =>
      comparisons(
        row({
          coins: [
            bitcoin({
              followed: followed(),
              traded: { paper: null, real: live({ net }) },
            }),
          ],
        })
      )
    expect(against(130)).toEqual([
      "The real-money trades on Bitcoin are in line with the test: they make $0.010 less on each contract, which can be chance.",
    ])
    expect(against(230)[0]).toContain("they make the same on each contract")
    expect(against(-700)).toEqual([
      "The real-money trades on Bitcoin are behind the test: they make $0.093 less on each contract. That is more than chance explains.",
    ])
    expect(against(900)[0]).toContain(
      "are ahead of the test: they make $0.067 more"
    )
  })

  it("holds the trades on each coin against the test on that coin", () => {
    const both = row({
      coins: [
        // On Bitcoin the bot makes what the test made there.
        bitcoin({
          followed: followed({ net: 230 }),
          traded: { paper: live({ net: 230 }), real: null },
        }),
        // On Ethereum the same trades are far behind that coin's own test.
        ether({
          followed: followed({ net: 900 }),
          traded: { paper: live({ net: 230 }), real: null },
        }),
        // Nobody followed it on Solana, and its backtest ran with Ethereum's prices.
        bitcoin({
          series: "KXSOL15M",
          name: "Solana",
          traded: { paper: live({ net: 230 }), real: null },
        }),
      ],
      backtested: onEther(),
    })
    expect(comparisons(both)).toEqual([
      "The paper trades on Bitcoin are in line with the test: they make the same on each contract, which can be chance.",
      "The paper trades on Ethereum are behind the test: they make $0.067 less on each contract. That is more than chance explains.",
      "There is no test on Solana to hold the bots against.",
    ])
  })

  it("says which trades wait for their result", () => {
    const waiting = bitcoin({
      followed: followed(),
      traded: { paper: null, real: live({ trades: 0 }) },
    })
    expect(comparedSide(row(), waiting)).toBe("real")
    expect(comparisons(row({ coins: [waiting] }))).toEqual([
      "No real-money trade on Bitcoin has a result yet, so there is nothing to compare with the test.",
    ])
  })

  it("is about real money, unless only the trades on paper can say something", () => {
    const paper = live({})
    const few = live({ trades: 3, days: 2 })
    const both = (real: Traded | null) =>
      comparedSide(
        row(),
        bitcoin({ followed: followed(), traded: { paper, real } })
      )
    expect(both(live({}))).toBe("real")
    expect(both(few)).toBe("paper")
    expect(both(null)).toBe("paper")
    expect(
      comparedSide(
        row(),
        bitcoin({ followed: followed(), traded: { paper: null, real: few } })
      )
    ).toBe("real")
  })
})

it("links to the Backtest page only with a rule that the page can find", () => {
  expect(testAddress("version:learned-odds@12")).toBe(
    "/backtest?rule=version%3Alearned-odds%4012"
  )
  expect(testAddress("saved:one")).toBe("/backtest?rule=saved%3Aone")
  expect(testAddress("run:one")).toBeNull()
  expect(testAddress("trial:one")).toBeNull()
})

describe("the words of the K scores", () => {
  const scores = {
    profit: 62,
    safety: 48,
    days: 90,
    paths: 2_000,
    start: 100 * DOLLAR,
    low: 20 * DOLLAR,
    middle: 1_740 * DOLLAR,
    high: 9_000 * DOLLAR,
    profitable: 0.91,
    dead: 0,
    fall: 0.47,
  }

  it("says what each score is read from", () => {
    expect(kScoreWords(scores)).toEqual({
      profit:
        "The score goes by the middle one of 2,000 replays: $100 became $1,740 in 90 days. The range says how far others ended from it.",
      safety:
        "91 of 100 replays ended above $100. 0 of 100 died. A typical one fell 47% from its high on the way.",
      short: {
        profit: "By the middle one of the replays",
        safety: "91 of 100 replays made money",
      },
      warning: null,
    })
  })

  it("adds one sentence, and no more, for what speaks against it", () => {
    expect(kScoreWords({ ...scores, fall: 0.6 }).warning).toBe(
      "Big swings: half of the replays fell by more than 60% on the way."
    )
    expect(kScoreWords({ ...scores, profitable: 0.2, fall: 0.9 }).warning).toBe(
      "Most replays lost money."
    )
  })
})

describe("the nightly tests", () => {
  const account = (middle: number, days = 61) => ({
    start: 100 * DOLLAR,
    end: 150 * DOLLAR,
    days,
    kScores: {
      profit: 30,
      safety: 40,
      days: 90,
      paths: 2_000,
      start: 100 * DOLLAR,
      low: 0,
      middle: middle * DOLLAR,
      high: 0,
      profitable: 0.7,
      dead: 0,
      fall: 0.2,
    },
  })
  const night = (
    series: string,
    market: string,
    ts = DEC_5,
    middle = 200
  ): StrategyRow["nightly"][number] => ({
    series,
    market,
    line: { ts, stats: stats(), tradesADay: 4, account: account(middle) },
  })
  const problem: StrategyRow["nightly"][number] = {
    series: "KXSOL15M",
    market: "Solana",
    line: { ts: DEC_5, problem: "No day of this data has the odds." },
  }
  const untested: StrategyRow["nightly"][number] = {
    series: "KXXRP15M",
    market: "XRP",
    line: null,
  }
  const BTC = night("KXBTC15M", "Bitcoin")
  const ETH = night("KXETH15M", "Ethereum", DEC_5, 300)
  const mine = { ...onEther(), ts: OCT_5, account: account(500, 30) }

  it("show the newer of your backtest and the night's test, and say which", () => {
    const older = row({ nightly: [BTC, ETH], backtested: mine })
    // The night's test on the coin of your backtest.
    expect(moneyWords(older)).toEqual({
      became: "$100 became $150 in 61 days",
      where:
        "in the nightly test of Dec 5 with the prices of Ethereum, with the trade size that the Backtest page opens with",
    })
    expect(scoresOf(older)?.middle).toBe(300 * DOLLAR)
    expect(testWords(older)).toContain("The nightly test of Dec 5 on Ethereum")
    const newer = row({
      nightly: [BTC],
      backtested: { ...mine, ts: DEC_5 + 1 },
    })
    expect(moneyWords(newer)?.where).toContain("in the newest backtest")
    expect(scoresOf(newer)?.middle).toBe(500 * DOLLAR)
    expect(testOf(ether(), mine, [ETH])?.kind).toBe("nightly")
  })

  it("stand in the results of a strategy that nobody followed, a line a coin", () => {
    const lines = resultLines(
      row({ nightly: [BTC, problem], backtested: mine })
    )
    expect(lines.map(({ name }) => name)).toEqual([
      "Ethereum backtest",
      "Bitcoin nightly test",
    ])
  })

  it("put brackets around the hours of a coin in every sentence", () => {
    const tests = {
      nightly: [night("KXBTCD", HOURLY)],
      coins: [hourly({ traded: { paper: traded(stats()), real: null } })],
    }
    const nightly = row(tests)
    expect(testWords(nightly)).toContain(
      "The nightly test of Dec 5 on Bitcoin (hourly levels, last 15 minutes) made $0.023 on each contract"
    )
    expect(moneyWords(nightly)?.where).toContain(
      "in the nightly test of Dec 5 with the prices of Bitcoin (hourly levels, last 15 minutes), with"
    )
    expect(resultLines(nightly).map(({ name }) => name)).toEqual([
      "Bitcoin (hourly levels, last 15 minutes) nightly test",
      "Bitcoin (hourly levels, last 15 minutes) on paper",
    ])
    expect(comparisons(nightly)[0]).toContain(
      "The paper trades on Bitcoin (hourly levels, last 15 minutes) are in line with the test"
    )
    expect(compareWords({ kind: "no_trades" }, "real", HOURLY)).toContain(
      "No real-money trade on Bitcoin (hourly levels, last 15 minutes) has a result yet"
    )
    const followedOn = row({ coins: [hourly({ followed: followed() })] })
    expect(testWords(followedOn)).toContain(
      "its test on Bitcoin (hourly levels, last 15 minutes) made"
    )
    expect(resultLines(followedOn).map(({ name }) => name)).toEqual([
      "Bitcoin (hourly levels, last 15 minutes) test",
    ])
    const own = row({
      backtested: { ...onEther(), series: "KXBTCD", market: HOURLY },
    })
    expect(resultLines(own).map(({ name }) => name)).toEqual([
      "Bitcoin (hourly levels, last 15 minutes) backtest",
    ])
  })

  it("say why there are no scores", () => {
    expect(noScoresWords(row({ nightly: [problem] }))).toBe(
      "K scores: none. No day of this data has the odds."
    )
    expect(noScoresWords(row({ nightly: [untested] }))).toBe(
      "K scores: not tested yet."
    )
  })

  it("say what a night without scores lacks: trades, bets, or a size for them", () => {
    const account = {
      ...{ start: 100 * DOLLAR, end: 100 * DOLLAR, days: 46 },
      kScores: null,
    }
    const line = (days: number, more: object = {}) => ({
      ...{ ts: DEC_5, tradesADay: null, stats: stats({ days }), account },
      ...more,
    })
    expect(nightLacks(line(1))).toBe("Traded on 1 day, a score takes 20")
    expect(nightLacks(line(20))).toBe(
      "Its test account bet on fewer than 20 days"
    )
    expect(nightLacks(line(46, { account: null }))).toBe(
      "This data cannot size its bets"
    )
    expect(nightLacks({ ts: DEC_5, problem: "No odds." })).toBe("No odds.")
    expect(nightLacks(null)).toBe("No scores yet")
  })
})
