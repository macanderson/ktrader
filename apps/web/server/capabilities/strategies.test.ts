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
    versions: {
      ref: string
      nightlyTests: Record<string, unknown>[]
    }[]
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
  // What both bots trade while nobody gave them anything, so it is listed.
  const tested = findVersion("learned-odds@5")
  if (!tested) throw new Error("The catalog has no such strategy.")
  await runScoreStrategies({
    store: tools.store,
    clock: { ...systemClock, now: () => NOW },
    viewer: OWNER,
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
  const other = STRATEGY_VERSIONS.find(({ rule }) => rule.market === "updown")
  expect(testsOf(`version:${other?.id}`)).toEqual([
    expect.objectContaining({
      none: "No night has tested it yet",
    }),
  ])
  // Every version of the catalog, whatever it made.
  expect(versions.map(({ ref }) => ref).toSorted()).toEqual(
    STRATEGY_VERSIONS.map(({ id }) => `version:${id}`).toSorted()
  )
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
      bot: "real",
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

it("deletes strategies for an agent, leaves the bots alone, and puts them back", async () => {
  const tools = testTools()
  const ask = async (name: string, input: unknown = {}) => {
    const answer = await invoke(name, input, {
      ...{ viewer: OWNER, tools, via: "mcp" as const, conversation: null },
    })
    if (!answer.ok || answer.value.kind !== "done")
      throw new Error(`${name}: ${JSON.stringify(answer)}`)
    return answer.value.value
  }
  const list = async () => {
    const read = (await ask("strategies_list")) as Listed & {
      deleted: { ref: string; assignedTo: string[] }[]
    }
    return {
      deleted: read.deleted,
      refs: read.strategies.flatMap((one) =>
        one.versions.map(({ ref }) => ref)
      ),
    }
  }
  // What both bots trade while nobody gave them anything.
  const [used, unused] = ["version:learned-odds@5", "version:learned-odds@2"]
  const before = await ask("bot_status", { bot: "paper" })
  await ask("strategy_delete", { strategies: [used, unused] })
  const { deleted, refs } = await list()
  expect(deleted.map(({ ref }) => ref).toSorted()).toEqual(
    [used, unused].toSorted()
  )
  expect(deleted.find(({ ref }) => ref === used)?.assignedTo).toEqual([
    ...["paper", "real"],
  ])
  expect(refs).toHaveLength(STRATEGY_VERSIONS.length - 2)
  // No setup trades one of the two, so all that the bot is and can start stays the same.
  expect(await ask("bot_status", { bot: "paper" })).toEqual(before)
  await ask("strategy_restore", { strategies: [unused] })
  const back = await list()
  expect(back.refs).toContain(unused)
  expect(back.deleted.map(({ ref }) => ref)).toEqual([used])
})

it("says of each strategy week by week whether it improves", async () => {
  const tools = testTools()
  const [version] = STRATEGY_VERSIONS
  if (!version) throw new Error("The catalog is empty.")
  await saveStrategies(tools.store, OWNER, "KXBTC15M", {
    through: NOW,
    versions: [
      {
        hash: version.hash,
        from: NOW - 60 * DAY,
        days: [
          // The four weeks end today, and the newest day of the record is yesterday.
          ...followedDays(NOW - 27 * DAY, 33, 20, 7_000, () => 18),
          ...followedDays(NOW, 27, 20, 7_000, () => 14),
        ],
      },
    ],
  })
  const answer = await invoke(
    "strategies_list",
    {},
    { viewer: OWNER, tools, via: "mcp", conversation: null }
  )
  if (!answer.ok || answer.value.kind !== "done") throw new Error("No list.")
  const { strategies } = answer.value.value as {
    strategies: {
      versions: { ref: string; coins: { followedOnKalshisPrices: unknown }[] }[]
    }[]
  }
  const row = strategies
    .flatMap(({ versions }) => versions)
    .find(({ ref }) => ref === `version:${version.id}`)
  expect(row?.coins[0]?.followedOnKalshisPrices).toMatchObject({
    trend: {
      result: "getting worse",
      last4WeeksCentsAContract: -1,
      the8WeeksBeforeCentsAContract: 19,
      differenceCents: -20,
    },
  })
})
