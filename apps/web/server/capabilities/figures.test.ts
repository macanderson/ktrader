/** The charts that are not about a price over time: who asks names them, and every number comes from the books. */
import { type Chart, chartInput } from "@ktrader/capabilities/chart"
import type { FigureAsked } from "@ktrader/capabilities/chart-figures"
import { addBot } from "@ktrader/core/bots/list"
import { newRunId } from "@ktrader/core/bots/run-id"
import { orderPrefix, type SetPlan } from "@ktrader/core/plan-legs"
import { newClientId } from "@ktrader/core/risk/order-machine"
import {
  findVersion,
  STRATEGY_VERSIONS,
  versionName,
} from "@ktrader/core/strategy/catalog"
import { type BotOwner, changeBotList, saveBotHistory } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes, predictions } from "@ktrader/db/schema"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import {
  fill,
  followed,
  order,
  outcome,
  run,
} from "@ktrader/db/testing/samples"
import { SEALED_WORDS } from "@ktrader/live/jobs/seal"
import { sampleDays } from "@ktrader/live/testing/strategies"
import { saveTrack } from "@ktrader/live/testing/track"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { NOW, OWNER, testTools } from "../testing/tools"

import { type Asker, invoke } from "./invoke"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const TRIAL = "b00001"

const ruleOf = (id: string) => {
  const version = findVersion(id)
  if (!version) throw new Error(`The catalog has no ${id}.`)
  return { rule: version.rule, name: versionName(version) }
}
const [FIRST, SECOND] = [ruleOf("learned-odds@5"), ruleOf("learned-odds@4")]
const plan: SetPlan = {
  kind: "set",
  legs: [
    { id: "a", rule: FIRST.rule, markets: [{ series: "KXETH15M", share: 1 }] },
    { id: "b", rule: SECOND.rule, markets: [{ series: "KXBTCD", share: 1 }] },
  ],
}

/** A contract costs its price, and a cent of fees. `days` is how long ago it was bought. */
type Bought = [
  leg: "a" | "b",
  days: number,
  contracts: number,
  cents: number,
  result: "yes" | "no" | null,
]
const PAPER: Bought[] = [
  ["a", 3, 10, 40, "yes"],
  ["a", 3, 10, 90, "no"],
  ["b", 1, 20, 92, "yes"],
  ["b", 1, 5, 30, "no"],
  ["a", 0, 5, 50, null],
]
/** In dollars: 5.90, -9.10, 1.40 and -1.55. */
const MADE = [5.9, -9.1, 1.4, -1.55]
const SUM = -3.35

let database: TestDatabase
let asker: Asker

beforeAll(async () => {
  database = await openTestDatabase()
  const { db } = database
  await ensureSchema(db)
  const tools = testTools(OWNER, () => Promise.resolve(db))
  asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
  await changeBotList(tools.store, OWNER, (bots) =>
    addBot(bots, {
      ...{ id: TRIAL, name: "Trial", side: "paper", series: null },
      ...{ share: null, version: null, createdTs: NOW, archivedTs: null },
    })
  )
  const save = async (
    side: "paper" | "real",
    id: string,
    bought: readonly Bought[]
  ) => {
    const own = bought.map(([leg, days, contracts, cents, result], n) => {
      const ticker = `${leg === "a" ? "KXETH15M" : "KXBTCD"}-${id.toUpperCase()}-${n}`
      const sent = {
        clientId: newClientId(orderPrefix(id, leg), ticker, n),
        ...{ ticker, qty: contracts * 100, price: cents * 100 },
      }
      const ts = NOW - days * DAY + n * MINUTE
      return { ...sent, result, ts, fees: contracts * 10_000 }
    })
    const owner: BotOwner = { ...OWNER, side }
    await saveBotHistory(db, owner, {
      run: run({
        ...{ id, mode: side === "real" ? "live" : "paper", plan },
        ...{ startedTs: NOW - 4 * DAY, updatedTs: NOW },
      }),
      orders: own.map(({ result: _, ts, ...sent }) =>
        order({
          ...{ ...sent, filledQty: sent.qty, status: "filled" },
          createdTs: ts,
        })
      ),
      fills: own.map(({ fees: fee, clientId, ticker, qty, price, ts }, n) =>
        fill({
          ...{ id: `${id}-${n}`, clientId, ticker, qty, price, fee, ts },
          book: "bid",
        })
      ),
    })
    await db
      .insert(outcomes)
      .values(
        own.flatMap(({ ticker, result }) =>
          result === null
            ? []
            : [{ ...outcome({ ticker, result }), recordedTs: NOW }]
        )
      )
  }
  await save("paper", "now", PAPER)
  await save("real", "money", [["a", 2, 10, 50, "yes"]])
  await save("paper", newRunId(false, NOW - 2 * DAY, TRIAL), [
    ["b", 2, 10, 20, "yes"],
  ])
})
afterAll(() => database.close())

/** What a figure is asked for with: the rest has its defaults. */
type Loose = { show: FigureAsked["show"] } & Record<string, unknown>
const answerOf = (figure: Loose) =>
  invoke("chart_draw", { title: "A chart", figure }, asker)
async function draw(figure: Loose): Promise<Chart> {
  const answer = await answerOf(figure)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return (answer.value as { value: Chart }).value
}
const refused = async (figure: Loose): Promise<string> => {
  const answer = await answerOf(figure)
  return answer.ok ? "It was drawn." : answer.refusal.error
}
/** The bars of the first pane, by the names they stand on. */
async function barsOf(figure: Loose) {
  const { panes } = await draw(figure)
  const [pane] = panes
  const names = pane?.across?.kind === "names" ? pane.across.names : []
  return (pane?.series ?? []).map((one) => {
    if (one.style !== "bars") throw new Error("These are no bars.")
    return {
      label: one.label,
      bars: one.values.flatMap((value, at) =>
        value === null ? [] : [[names[at], Number(value.toFixed(6))]]
      ),
      trades: one.trades?.filter((count) => count !== null),
      names,
    }
  })
}
const sum = (values: readonly (number | null)[]) =>
  Number(values.reduce<number>((all, one) => all + (one ?? 0), 0).toFixed(6))

describe("what trades made", () => {
  it("has every day, also the one between without a trade, and leaves out what has no result", async () => {
    const [day] = await barsOf({ show: "trades", bots: ["paper"], by: "day" })
    expect(day).toMatchObject({
      names: ["Dec 25", "Dec 26", "Dec 27"],
      bars: [
        ["Dec 25", -3.2],
        ["Dec 27", -0.15],
      ],
      trades: [2, 2],
    })
    const chart = await draw({ show: "trades", bots: ["paper"], by: "day" })
    expect(chart.money).toEqual(["paper"])
    expect(chart.sources[0]).toBe(
      "Paper: 4 trades with a result, from the bot's own books, after fees. So few say little yet. 1 without a result yet left out."
    )
  })

  it.each([
    "week",
    "weekday",
    "hour",
    "strategy",
    "contract_type",
    "asset",
    "side",
    "entry_price",
    "bot",
  ])("adds up to the same by %s", async (by) => {
    const [all] = await barsOf({ show: "trades", bots: ["paper"], by })
    expect(sum(all?.bars.map(([, value]) => value as number) ?? [])).toBe(SUM)
  })

  it("names the strategies and stacks what adds up", async () => {
    const asks = { show: "trades", bots: ["paper"], by: "day" } as const
    const parts = await barsOf({ ...asks, split: "strategy" })
    expect(
      parts
        .map(({ label, bars }) => [label, bars.map(([, value]) => value)])
        .sort()
    ).toEqual(
      [
        [FIRST.name, [-3.2]],
        [SECOND.name, [-0.15]],
      ].sort()
    )
    const stacked = async (measure: string) =>
      (await draw({ ...asks, split: "strategy", measure })).panes[0]?.stacked
    expect(await stacked("fees")).toBe(true)
    expect(await stacked("win_rate")).toBeUndefined()
  })

  it("puts bots beside each other, each with its own money, and never adds them", async () => {
    const asks = {
      show: "trades",
      bots: ["real", "paper", TRIAL],
      by: "day",
    } as const
    expect(
      (await barsOf(asks)).map(({ label, bars }) => [label, bars])
    ).toEqual([
      ["Real money", [["Dec 26", 4.9]]],
      [
        "Paper",
        [
          ["Dec 25", -3.2],
          ["Dec 27", -0.15],
        ],
      ],
      ["Trial, paper", [["Dec 26", 7.9]]],
    ])
    expect(await draw(asks)).toMatchObject({ money: ["real", "paper"] })
    expect(await refused({ ...asks, split: "side" })).toMatch(/one bot/)
  })

  it("counts only the days and contracts that were asked for", async () => {
    const asks = { show: "trades", bots: ["paper"], by: "asset" } as const
    expect((await barsOf({ ...asks, from: "2026-12-26" }))[0]?.bars).toEqual([
      ["Bitcoin", -0.15],
    ])
    expect((await barsOf({ ...asks, asset: "ETH" }))[0]?.bars).toEqual([
      ["Ethereum", -3.2],
    ])
    expect(await refused({ ...asks, asset: "EURUSD" })).toMatch(
      /no trade with a result/
    )
  })

  it("says what is wrong with a request", async () => {
    const asks = { show: "trades", bots: ["paper"], by: "day" } as const
    expect(await refused({ ...asks, split: "day" })).toMatch(/Choose two/)
    expect(await refused({ ...asks, from: "2026-13-40" })).toMatch(/no day/)
    expect(await refused({ ...asks, bots: ["b99999"] })).toMatch(/\.$/)
    const both = await invoke("chart_draw", { title: "Nothing" }, asker)
    expect(both).toMatchObject({
      refusal: { error: expect.stringContaining("either panes") as string },
    })
  })
})

describe("over time and one by one", () => {
  it("adds the profit up from nothing, and says how far below its best it was", async () => {
    const { panes } = await draw({
      ...{ show: "cumulative_profit", bots: ["paper"], drawdown: true },
    })
    const lines = panes.map(({ series: [one] }) =>
      one?.style === "area"
        ? one.points.map(({ value }) => Number(value?.toFixed(2)))
        : []
    )
    expect(lines).toEqual([
      [0, 5.9, -3.2, -1.8, -3.35],
      [0, 0, -9.1, -7.7, -9.25],
    ])
  })

  it("has each trade in one range, and as one dot", async () => {
    const asks = { bots: ["paper"] }
    const [pane] = (await draw({ show: "histogram", ...asks })).panes
    const [bins] = pane?.series ?? []
    expect(
      bins?.style === "bins" && sum(bins.bins.map(({ value }) => value))
    ).toBe(MADE.length)
    const [cloud] = (await draw({ show: "scatter", ...asks })).panes
    expect(cloud?.across).toMatchObject({ unit: "cents" })
    const [dots] = cloud?.series ?? []
    expect(
      dots?.style === "dots" && dots.dots.map(({ x, y }) => [x, y])
    ).toEqual([
      [40, 5.9],
      [90, -9.1],
      [92, 1.4],
      [30, -1.55],
    ])
  })

  it("has a cell for each weekday and hour, empty without a trade", async () => {
    const [pane] = (await draw({ show: "heatmap", bots: ["paper"] })).panes
    const [cells] = pane?.series ?? []
    if (cells?.style !== "cells") throw new Error("These are no cells.")
    expect(cells.rows).toHaveLength(7)
    expect(cells.values[0]).toHaveLength(24)
    expect(cells.values.flat().filter((value) => value !== null)).toHaveLength(
      2
    )
    expect(sum(cells.values.flat())).toBe(SUM)
  })
})

describe("against what was expected", () => {
  it("holds prices paid against how often they won", async () => {
    const chart = await draw({
      ...{ show: "calibration", odds: "prices_paid", bot: "paper" },
    })
    const [pane] = chart.panes
    const [dots] = pane?.series ?? []
    expect(chart.money).toEqual(["paper"])
    expect(pane?.equal).toBe(true)
    expect(
      dots?.style === "dots" &&
        dots.dots.map(({ x, y, trades }) => [x, y, trades])
    ).toEqual([
      [30, 0, 1],
      [40, 100, 1],
      [91, 50, 2],
    ])
  })

  it("takes the odds of the journal, and nothing that is sealed", async () => {
    const { db } = database
    const at = (ticker: string, seriesTicker: string) => ({
      ...followed(ticker, NOW - DAY),
      ...{ seriesTicker, eventTicker: ticker },
      ...{ blended: 0.72, model: 0.31, market: 0.66 },
      closeTs: NOW - DAY + 5.5 * MINUTE,
    })
    const open = "KXETH15M-26DEC271000-00"
    const sealed = "KXBTC15M-26DEC271000-00"
    await db
      .insert(predictions)
      .values([at(open, "KXETH15M"), at(sealed, "KXBTC15M")])
    await db.insert(outcomes).values(
      [[open, "KXETH15M"] as const, [sealed, "KXBTC15M"] as const].map(
        ([ticker, seriesTicker]) => ({
          ...outcome({ ticker, seriesTicker, eventTicker: ticker }),
          ...{ closeTs: NOW - DAY + 5.5 * MINUTE, recordedTs: NOW },
        })
      )
    )
    const dotsOf = async (odds: string) => {
      const { panes, sources } = await draw({ show: "calibration", odds })
      expect(sources).toContain(SEALED_WORDS)
      const [one] = panes[0]?.series ?? []
      return one?.style === "dots"
        ? one.dots.map(({ x, trades }) => [Math.round(x), trades])
        : []
    }
    expect(await dotsOf("blended")).toEqual([[72, 1]])
    expect(await dotsOf("ktrader")).toEqual([[31, 1]])
    expect(await dotsOf("kalshi")).toEqual([[66, 1]])
  })

  it("holds each strategy against its test, and the sum against what was promised", async () => {
    const [version] = STRATEGY_VERSIONS
    if (!version) throw new Error("The catalog is empty.")
    await saveTrack(
      asker.tools.store,
      OWNER,
      // 8 of 10 won at 70¢ with a cent of fees make 9¢ each.
      sampleDays(NOW, 6, 10, 7_000, () => 8).map((live) => ({
        ...{ side: "paper", strategy: version.hash, series: "KXETH15M" },
        ...{ runs: ["r1"], live, profit: null },
        test: { trades: 900, days: 60, net: 300, margin: 100 },
      }))
    )
    const [live, test] = await barsOf({ show: "against_tests", bot: "paper" })
    expect([live?.label, live?.bars, live?.trades]).toEqual([
      "Live",
      [[expect.stringContaining(versionName(version)), 9]],
      [60],
    ])
    expect([test?.bars[0]?.[1], test?.trades]).toEqual([3, [900]])

    const { panes } = await draw({
      ...{ show: "against_tests", bot: "paper", view: "over_time" },
    })
    expect(
      panes[0]?.series.map(
        (one) => one.style === "steps" && one.points.at(-1)?.value
      )
    ).toEqual([5.4, 1.8])
    expect(
      await refused({ show: "against_tests", bot: TRIAL, view: "over_time" })
    ).toMatch(/each_strategy/)
  })
})

describe("numbers of the agent's own", () => {
  const given = {
    show: "numbers",
    ...{ style: "bars", unit: "percent" },
    ...{ title: "Growth a day", acrossTitle: "Idea", names: ["One", "Two"] },
    series: [{ label: "Growth", values: [1.5, null] }],
    source: "Worked out from two answers above.",
  } as const

  it("say that they are", async () => {
    expect(await draw(given)).toMatchObject({
      given: true,
      sources: [given.source],
      panes: [{ unit: "percent", title: "Growth a day" }],
    })
  })

  it("need a name for each value, and an x for each dot", async () => {
    expect(await refused({ ...given, names: ["One"] })).toMatch(/2 values/)
    expect(await refused({ ...given, style: "scatter" })).toMatch(/as many x/)
    const [dots] = (
      await draw({
        ...{ ...given, style: "scatter" },
        series: [{ label: "Growth", values: [1.5, 2], x: [1, 3] }],
      })
    ).panes
    expect(dots?.series[0]).toMatchObject({
      dots: [
        { x: 1, y: 1.5 },
        { x: 3, y: 2 },
      ],
    })
  })

  it("cannot be slipped into a chart of the books", () => {
    expect(
      chartInput.safeParse({
        title: "Mixed",
        figure: { show: "drawdown", bots: ["paper"], values: [1] },
      }).success
    ).toBe(false)
  })
})
