import type { KScores } from "@ktrader/core/account"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import type { Standing } from "@ktrader/core/strategy/proven"
import { DOLLAR } from "@ktrader/core/units"
import { EVERY_CONTRACT } from "@ktrader/kalshi/contract-choice"
import { describe, expect, it } from "vitest"

import type { NightlyTest, StrategyRow } from "@/app/strategies/load"

import { seriesOnShelves, shelvesOf } from "./shelf"

const START = 100 * DOLLAR
const PASSES: Standing = { kind: "alone", setups: [] }
const BEHIND: Standing = { kind: "behind", best: 50, bestHash: "best" }

/** What a night made of a strategy. Null as a score where it could not be scored. */
const night = (
  series: string,
  profit: number | null,
  standing: Standing = PASSES,
  more: Partial<KScores> = {}
): NightlyTest => ({
  ...{ series, market: series, standing },
  line:
    profit === null
      ? { ts: 1, problem: "No day of this data has the odds." }
      : ({
          ts: 1,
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
  duty: StrategyRow["duty"] = []
): StrategyRow =>
  ({
    ...{ ref: `version:${ref}`, title: ref, rule: EVERY_MINUTE },
    ...{ nightly, duty, coins: [], assigned: [], trading: [] },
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

describe("the strategies on offer by asset class", () => {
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
      row(name, [
        night("KXBTC15M", 100, PASSES, { middle: middle * DOLLAR, safety }),
      ])
    const [shelf] = seen([made("much", 20_000, 60), made("more", 90_000, 30)])
    expect(shelf?.[1]).toEqual([
      ["more", "Bitcoin"],
      ["much", "Bitcoin"],
    ])
  })

  it("names only the contracts that a strategy passes the bar on", () => {
    const some = row("some", [
      night("KXBTC15M", 40),
      night("KXETH15M", 45, BEHIND),
    ])
    expect(seen([some])[0]?.[1]).toEqual([["some", "Bitcoin"]])
    // One that passes nowhere says how it did everywhere.
    const nowhere = row("nowhere", [
      night("KXBTC15M", 10, BEHIND),
      night("KXETH15M", null, { kind: "no_score" }),
    ])
    const [shelf] = shelvesOf([nowhere], EVERY_CONTRACT)
    expect(
      shelf?.rows[0]?.lines.map(({ scores, unscored }) => [
        scores?.profit ?? null,
        unscored,
      ])
    ).toEqual([
      [10, expect.any(String)],
      [null, "No day of this data has the odds."],
    ])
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

  it("puts a strategy on every contract that a bot trades it on, and names the bot only there", () => {
    const traded = row(
      "traded",
      [night("KXBTC15M", 40), night("KXETH15M", 10, BEHIND)],
      [
        { side: "real", series: "KXETH15M", isRunning: false },
        { side: "paper", series: "KXETH15M", isRunning: true },
        // Nobody has tested it there, and it stands there all the same.
        { side: "paper", series: "KXINXU", isRunning: true },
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
    // On Bitcoin alone it is only on offer.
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
