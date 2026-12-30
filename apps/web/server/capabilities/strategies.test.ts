/** What the nightly job works out is what `strategies_list` hands to a program. */
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { systemClock } from "@ktrader/live/clock"
import { runScoreStrategies } from "@ktrader/live/jobs/score-strategies"
import { expect, it } from "vitest"

import { publishSample, sampleDays } from "../../lib/backtest/testing"
import { NOW, OWNER, testTools } from "../testing/tools"

import { invoke } from "./invoke"

const DAY = 24 * 3_600_000

interface Listed {
  newestNightlyTest: string | null
  strategies: {
    versions: { ref: string; nightlyTests: Record<string, unknown>[] }[]
  }[]
}

it("reports the nightly test of a strategy with its scores", async () => {
  const tools = testTools()
  const today = Math.floor(NOW / DAY) * DAY
  await publishSample(
    tools.store,
    sampleDays({
      firstDay: today - 40 * DAY,
      days: 40,
      perDay: 24,
      withOdds: true,
    }),
    today,
    "btc-15m"
  )
  const tested = STRATEGY_VERSIONS.find(
    ({ rule: { market, entry } }) =>
      market === "updown" && entry.kind === "edge" && !entry.numbers
  )
  if (!tested) throw new Error("The catalog has no such strategy.")
  await runScoreStrategies({
    store: tools.store,
    clock: { ...systemClock, now: () => NOW },
    viewer: OWNER,
    openDb: () => Promise.resolve(null),
    catalog: [tested],
    deadline: NOW + 800_000,
  })
  const answer = await invoke(
    "strategies_list",
    {},
    { viewer: OWNER, tools, via: "mcp", conversation: null }
  )
  if (!answer.ok || answer.value.kind !== "done") throw new Error("No list.")
  const list = answer.value.value as Listed
  expect(list.newestNightlyTest).toBe(new Date(NOW).toISOString())
  const versions = list.strategies.flatMap((one) => one.versions)
  const testsOf = (ref: string) =>
    versions.find((one) => one.ref === ref)?.nightlyTests
  expect(testsOf(`version:${tested.id}`)).toMatchObject([
    {
      series: "KXBTC15M",
      coin: "Bitcoin",
      account: {
        startDollars: expect.any(Number) as number,
        kScores: { outOf: 100, kProfitScore: expect.any(Number) as number },
      },
    },
  ])
  const other = STRATEGY_VERSIONS.find(
    ({ id, rule }) => rule.market === "updown" && id !== tested.id
  )
  expect(testsOf(`version:${other?.id}`)).toEqual([
    expect.objectContaining({ none: "No night has tested it yet" }),
  ])
})
