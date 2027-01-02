import type { KScores } from "@ktrader/core/account"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import type { TrendKind } from "@ktrader/core/strategy/trend"
import { CENT, DOLLAR } from "@ktrader/core/units"
import { EVERY_CONTRACT } from "@ktrader/kalshi/contract-choice"
import { describe, expect, it } from "vitest"

import type { NightlyTest, OnCoin, StrategyRow } from "@/app/strategies/load"

import { type Order, seriesOnShelves, shelvesOf } from "./shelf"

const START = 100 * DOLLAR

/** What a night made of a strategy. Null as a score where it could not be scored. */
const night = (
  series: string,
  profit: number | null,
  more: Partial<KScores> = {}
): NightlyTest => ({
  ...{ series, market: series },
  line:
    profit === null
      ? { ts: 1, problem: "No day of this data has the odds." }
      : ({
          ts: 1,
          stats: { trades: 0 },
          account: {
            days: 60,
            kScores: {
              profit,
              safety: 50,
              start: START,
              middle: START,
              ...more,
            },
          },
        } as unknown as NightlyTest["line"]),
})

const row = (
  ref: string,
  nightly: NightlyTest[] = [],
  duty: StrategyRow["duty"] = [],
  coins: OnCoin[] = []
): StrategyRow =>
  ({
    ...{ ref: `version:${ref}`, title: ref, rule: EVERY_MINUTE },
    ...{ nightly, duty, coins, assigned: [], trading: [] },
  }) as unknown as StrategyRow

/** The names of each shelf with the contracts of each strategy. */
const seen = (rows: StrategyRow[], choice = EVERY_CONTRACT) =>
  shelvesOf(rows, choice).map(({ of, rows: each }) => [
    of.name,
    each.map(({ row: { title }, lines }) => [
      title,
      lines.map(({ facts }) => facts.asset.name).join(", "),
    ]),
  ])

describe("the strategies by asset class", () => {
  it("puts the best one first, and the best contract of each one first", () => {
    const rows = [
      row("low", [night("KXBTC15M", 20)]),
      row("none"),
      row("high", [night("KXBTC15M", 30), night("KXETH15M", 80)]),
    ]
    expect(seen(rows)).toEqual([
      [
        "Crypto",
        [
          ["high", "Ethereum, Bitcoin"],
          ["low", "Bitcoin"],
          // Nothing scored it yet, so it stands last and on the contracts that its rule is for.
          ["none", "Bitcoin"],
        ],
      ],
    ])
  })

  it("puts the one that made more first where both have the highest score there is", () => {
    const made = (name: string, middle: number, safety: number) =>
      row(name, [night("KXBTC15M", 100, { middle: middle * DOLLAR, safety })])
    const [shelf] = seen([made("much", 20_000, 60), made("more", 90_000, 30)])
    expect(shelf?.[1]).toEqual([
      ["more", "Bitcoin"],
      ["much", "Bitcoin"],
    ])
  })

  it("ranks those without scores by what a contract made, where they traded on enough days", () => {
    const unscored = (title: string, cents: number, days: number) =>
      row(title, [
        {
          ...{ series: "KXXRP15M", market: "XRP" },
          line: {
            ts: 1,
            stats: { trades: 300, days, net: cents * CENT, margin: CENT },
            account: { days: 46, kScores: null },
          } as unknown as NightlyTest["line"],
        },
      ])
    const rows = [
      unscored("rare", 27, 1),
      unscored("worse", -3, 46),
      unscored("better", -1, 32),
      row("scored", [night("KXXRP15M", 1)]),
      unscored("rare too", 30, 19),
    ]
    expect(seen(rows)[0]?.[1]).toEqual(
      ["scored", "better", "worse", "rare", "rare too"].map((title) => [
        title,
        "XRP",
      ])
    )
  })

  it("names every contract that a strategy is tested on, and says why one has no score", () => {
    const [shelf] = shelvesOf(
      [row("some", [night("KXBTC15M", 40), night("KXETH15M", null)])],
      EVERY_CONTRACT
    )
    expect(
      shelf?.rows[0]?.lines.map(({ scores, unscored }) => [
        scores?.profit ?? null,
        unscored,
      ])
    ).toEqual([
      [40, expect.any(String)],
      [null, "No day of this data has the odds."],
    ])
  })

  it("promises no score to one that never gets a test, tested there or only traded", () => {
    const neverTested = "The saved days do not say how large orders were."
    const waits = { series: "KXBTC15M", market: "Bitcoin", line: null }
    const unscored = (more: Partial<StrategyRow>) =>
      shelvesOf(
        [
          {
            ...row(
              "some",
              [waits],
              [
                {
                  side: "paper",
                  bot: "paper",
                  series: "KXETH15M",
                  isRunning: true,
                },
              ]
            ),
            ...more,
          },
        ],
        EVERY_CONTRACT
      )[0]?.rows[0]?.lines.map((line) => line.unscored)
    expect(unscored({ neverTested })).toEqual([neverTested, neverTested])
    expect(unscored({ neverTested: null })).toEqual([
      "No scores yet",
      "No scores yet",
    ])
  })

  it("sorts by what a contract made and by the trend too, with the unsure ones last", () => {
    const one = (
      title: string,
      profit: number,
      cents: number,
      [kind, difference]: [TrendKind, number],
      trades = 200
    ): StrategyRow => {
      const scored = night("KXBTC15M", profit)
      const followed = {
        weeks: [],
        trend: { kind, difference: difference * CENT, margin: 2 * CENT },
      } as unknown as OnCoin["followed"]
      return row(
        title,
        [
          {
            ...scored,
            line: {
              ...scored.line,
              stats: { trades, days: 20, net: cents * CENT, margin: CENT },
            } as unknown as NightlyTest["line"],
          },
        ],
        [],
        [
          {
            ...{ series: "KXBTC15M", name: "Bitcoin", followed },
            traded: { paper: null, real: null },
          },
        ]
      )
    }
    const rows = [
      one("surest", 52, 0.3, ["steady", 0.1]),
      one("most each", 30, 7, ["fading", -5]),
      one("better", 20, 2, ["improving", 6]),
      one("rare", 10, 40, ["too_early", 90], 3),
    ]
    const by = (order: Order) =>
      shelvesOf(rows, EVERY_CONTRACT, order)[0]?.rows.map(
        ({ row: { title } }) => title
      )
    expect(by("score")).toEqual(["surest", "most each", "better", "rare"])
    expect(by("each")).toEqual(["most each", "better", "surest", "rare"])
    expect(by("trend")).toEqual(["better", "surest", "most each", "rare"])
  })

  it("splits a strategy that trades two asset classes, each with its own scores", () => {
    const both = row("both", [night("KXINXU", 70), night("KXBTC15M", 30)])
    const other = row("other", [night("KXBTC15M", 50)])
    expect(seen([both, other])).toEqual([
      [
        "Crypto",
        [
          ["other", "Bitcoin"],
          ["both", "Bitcoin"],
        ],
      ],
      [expect.any(String), [["both", "S&P 500"]]],
    ])
  })

  it("has a badge for real money and for the main paper bot, and none for the paper bot that every version has of its own", () => {
    const badges = (side: "real" | "paper", bot?: string) => {
      const duty = { side, bot, series: "KXBTC15M", isRunning: true }
      const traded = row("one", [night("KXBTC15M", 40)], [
        duty,
      ] as StrategyRow["duty"])
      return shelvesOf([traded], EVERY_CONTRACT)[0]?.rows[0]?.bots
    }
    expect(badges("paper", "b00001")).toEqual([])
    expect(badges("paper", "paper")).toEqual([
      { side: "paper", isRunning: true },
    ])
    expect(badges("real", "b00001")).toEqual([
      { side: "real", isRunning: true },
    ])
    // A backend that is some minutes older names no bot.
    expect(badges("paper")).toEqual([{ side: "paper", isRunning: true }])
  })

  it("puts a strategy on every contract that a bot trades it on, and names the bot only there", () => {
    const traded = row(
      "traded",
      [night("KXBTC15M", 40), night("KXETH15M", 10)],
      [
        { side: "real", bot: "real", series: "KXETH15M", isRunning: false },
        { side: "paper", bot: "paper", series: "KXETH15M", isRunning: true },
        // Nobody has tested it there, and it stands there all the same.
        { side: "paper", bot: "paper", series: "KXINXU", isRunning: true },
      ]
    )
    const shelves = shelvesOf([traded], EVERY_CONTRACT)
    expect(
      shelves.map(({ of, rows: [first] }) => [
        of.name,
        first?.lines.map(({ facts, scores, unscored }) => [
          facts.asset.name,
          scores?.profit ?? unscored,
        ]),
        first?.bots,
      ])
    ).toEqual([
      [
        "Crypto",
        [
          ["Bitcoin", 40],
          ["Ethereum", 10],
        ],
        [
          { side: "real", isRunning: false },
          { side: "paper", isRunning: true },
        ],
      ],
      [
        "Stock indexes",
        [["S&P 500", "No scores yet"]],
        [{ side: "paper", isRunning: true }],
      ],
    ])
    // No bot trades it on Bitcoin.
    const [bitcoin] = shelvesOf([traded], { ...EVERY_CONTRACT, asset: ["BTC"] })
    expect(bitcoin?.rows[0]?.bots).toEqual([])
  })

  it("shows only the contracts that were chosen, and ranks by them", () => {
    const rows = [
      row("high", [night("KXBTC15M", 30), night("KXETH15M", 80)]),
      row("low", [night("KXBTC15M", 40)]),
    ]
    expect(seriesOnShelves(rows).sort()).toEqual([
      "KXBTC15M",
      "KXBTC15M",
      "KXETH15M",
    ])
    const only = (asset: string) =>
      seen(rows, { ...EVERY_CONTRACT, asset: [asset] })[0]?.[1]
    expect(only("BTC")).toEqual([
      ["low", "Bitcoin"],
      ["high", "Bitcoin"],
    ])
    expect(only("ETH")).toEqual([["high", "Ethereum"]])
    expect(seen(rows, { ...EVERY_CONTRACT, asset: ["XRP"] })).toEqual([])
  })
})
