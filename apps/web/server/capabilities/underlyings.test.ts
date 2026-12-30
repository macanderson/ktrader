import { systemClock } from "@ktrader/live/clock"
import { finish } from "@ktrader/live/jobs/testing/market"
import { runUnderlyingValues } from "@ktrader/live/jobs/underlying-values"
import { underlyingChartOf } from "@ktrader/kalshi/underlying-charts"
import { fakeCharts } from "@ktrader/live/testing/underlying-charts"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { type Asker, forModel, invoke } from "./invoke"

let tools: TestTools
let asker: Asker
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
})
afterEach(() => {
  vi.useRealTimers()
})

interface Told {
  underlyings: { id: string }[]
}
async function list() {
  const answer = await invoke("underlying_values_list", {}, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value
}
const told = async (id: string) =>
  ((await list()).value as Told).underlyings.find((one) => one.id === id)

it("names every underlying before anything is saved", async () => {
  expect(await told("USDJPY")).toEqual({
    id: "USDJPY",
    name: "US dollar in Japanese yen",
    source: "pyth",
    every: "second",
    firstDay: null,
    lastDay: null,
    openDays: [],
    daysWithoutPrices: [],
    oldestPrice: null,
    newestPrice: null,
    isGoingBack: true,
  })
  expect(await told("BTC")).toBeUndefined()
})

it("tells which days of an underlying are saved, and none of its prices", async () => {
  const gold = underlyingChartOf("GOLD")
  if (!gold) throw new Error("No gold")
  const { rest } = fakeCharts({
    now: () => Date.now(),
    since: Date.UTC(2026, 11, 24),
  })
  await finish(
    runUnderlyingValues({
      store: tools.store,
      clock: systemClock,
      deadline: NOW + 800_000,
      rest,
      rows: [gold],
    })
  )
  expect(await told("GOLD")).toEqual({
    id: "GOLD",
    name: "Gold",
    source: "pyth",
    every: "second",
    firstDay: "2026-12-17",
    lastDay: "2026-12-28",
    // Those of the last seven days whose missing charts are asked for once more tomorrow,
    // Sunday evening, which is also in the chart of Monday, and Monday, which goes on.
    openDays: [
      "2026-12-20",
      "2026-12-21",
      "2026-12-22",
      "2026-12-23",
      "2026-12-27",
      "2026-12-28",
    ],
    daysWithoutPrices: ["2026-12-17", "2026-12-18"],
    oldestPrice: "2026-12-24T00:00:01.000Z",
    newestPrice: "2026-12-28T19:00:00.000Z",
    isGoingBack: false,
  })
  expect(forModel("underlying_values_list", await list())).not.toContain(
    "Cut off here"
  )
})
