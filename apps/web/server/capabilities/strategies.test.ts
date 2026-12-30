/** What the nightly job works out is what `strategies_list` hands to a program. */
import { CAPABILITIES } from "@ktrader/capabilities/registry"
import { findVersion, STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { assignSet } from "@ktrader/db"
import { systemClock } from "@ktrader/live/clock"
import { runScoreStrategies } from "@ktrader/live/jobs/score-strategies"
import {
  sampleDays as followedDays,
  saveStrategies,
} from "@ktrader/live/testing/strategies"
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

it("hands on what the last days propose, with an input that the named capability takes", async () => {
  const tools = testTools()
  const [onDuty, better] = ["learned-odds@4", "learned-odds@12"].map((id) =>
    findVersion(id)
  )
  if (!onDuty || !better) throw new Error("The catalog lost a version.")
  await saveStrategies(tools.store, OWNER, "KXBTC15M", {
    through: NOW,
    versions: [onDuty, better].map(({ hash }, n) => ({
      hash,
      from: NOW - 30 * DAY,
      days: followedDays(NOW, 30, 20, 7_000, () => 15 + n),
    })),
  })
  const markets = [{ series: "KXBTC15M", share: 0.5, grows: true as const }]
  await assignSet(tools.store, { ...OWNER, side: "real" }, NOW, [
    { id: "btc", rule: onDuty.rule, markets },
  ])
  const answer = await invoke(
    "strategies_list",
    {},
    { viewer: OWNER, tools, via: "mcp", conversation: null }
  )
  if (!answer.ok || answer.value.kind !== "done") throw new Error("No list.")
  const { proposals } = answer.value.value as {
    proposals: { toCarryOut: { capability: string; input: unknown } }[]
  }
  expect(proposals).toMatchObject([
    { bot: "real", coins: [{ coin: "Bitcoin" }] },
  ])
  const carry = proposals[0]?.toCarryOut
  expect(carry).toEqual({
    capability: "bot_assign_strategies",
    input: {
      side: "real",
      onPlan: expect.stringMatching(/^set-/) as string,
      strategies: [
        {
          id: "btc",
          strategy: "version:learned-odds@12",
          markets: [{ series: "KXBTC15M", sharePercent: 50, grows: true }],
        },
      ],
    },
  })
  expect(
    CAPABILITIES.bot_assign_strategies.input.safeParse(carry?.input).success
  ).toBe(true)
})
