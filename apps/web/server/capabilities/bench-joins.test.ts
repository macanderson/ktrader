/**
 * That the bench tells of each leg what belongs to its own series, and of several things about
 * one leg the right one (`bench-legs.ts` and the files beside it). Every number is made up.
 */
import { bodyHash, STRATEGIES } from "@ktrader/core/strategy/catalog"
import { toBody } from "@ktrader/core/strategy/body"
import { withdrawStrategyVersion } from "@ktrader/db"
import { takeStrategyCatalog } from "@ktrader/db/strategy-catalog"
import { RULE } from "@ktrader/db/testing/samples"
import { writeSampleScores } from "@ktrader/live/testing/scores"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"
import { expect, it, vi } from "vitest"

import {
  barAt,
  benchWorld,
  ETHER,
  JUDGED,
  legOf,
  ON_PAPER,
  runOf,
  SOLANA,
  WITH_MONEY,
} from "../testing/bench"
import { NOW, OWNER } from "../testing/tools"

/** The made-up results here lie in the sealed weeks. */
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  JANUARY_TEST_RESULT: "made up",
}))

const DAY = 86_400_000
const { world, says, ask, bench, makeBot, writeDown, judge, trade } =
  benchWorld()

/** Days that a version was followed on a series, ten trades on each. */
const follow = (series: typeof ETHER | typeof SOLANA, days: number) =>
  saveStrategies(world.tools.store, OWNER, series, {
    through: NOW,
    versions: [
      {
        ...{ hash: ON_PAPER.hash, from: NOW - days * DAY },
        days: sampleDays(NOW, days, 10, 6_000, () => 7),
      },
    ],
  })

it("gives each leg the trades and the followed days of its own series", async () => {
  await trade(ON_PAPER, ETHER, { mode: "paper", bot: "paper", days: 3 })
  await trade(ON_PAPER, SOLANA, { mode: "paper", bot: "paper", days: 5 })
  await trade(ON_PAPER, SOLANA, { mode: "live", bot: "real", days: 2 })
  await follow(ETHER, 4)
  await follow(SOLANA, 6)
  const read = await bench()
  expect(legOf(read, ON_PAPER, ETHER)).toMatchObject({
    arrived: { paper: { trades: 3, days: 3 }, real: null },
    expected: { from: "followed_days", trades: 40, days: 4 },
  })
  expect(legOf(read, ON_PAPER, SOLANA)).toMatchObject({
    arrived: { paper: { trades: 5, days: 5 }, real: { trades: 2, days: 2 } },
    expected: { from: "followed_days", trades: 60, days: 6 },
  })
})

it("expects what the nightly test made before what the followed days made, each on its own series", async () => {
  await trade(ON_PAPER, ETHER, { mode: "paper", bot: "paper", days: 1 })
  await trade(ON_PAPER, SOLANA, { mode: "paper", bot: "paper", days: 1 })
  await follow(ETHER, 4)
  await follow(SOLANA, 6)
  await writeSampleScores(
    world.tools.store,
    ...([OWNER, "eth-15m", { [ON_PAPER.hash]: 70 }, NOW] as const)
  )
  const read = await bench()
  expect(legOf(read, ON_PAPER, ETHER).expected).toMatchObject({
    ...{ from: "nightly_test", trades: 840, days: 60, tradesADay: 14 },
  })
  expect(legOf(read, ON_PAPER, SOLANA).expected).toMatchObject({
    ...{ from: "followed_days", trades: 60 },
  })
})

it("names on each leg the bots of its own series, each with its own stake", async () => {
  const wren = await makeBot("Wren", ON_PAPER, SOLANA, { money: "paper" })
  const finch = await makeBot("Finch", ON_PAPER, ETHER, { money: "paper" })
  await says({ id: wren, side: "paper" }, runOf(ON_PAPER, SOLANA, 0.3))
  await says({ id: finch, side: "paper" }, runOf(ON_PAPER, ETHER, 0.6))
  const read = await bench()
  const bots = (series: string) =>
    legOf(read, ON_PAPER, series).bots.map(({ name, stakePercent }) => [
      name,
      stakePercent,
    ])
  expect(bots(SOLANA)).toEqual([["Wren", 30]])
  expect(bots(ETHER)).toEqual([["Finch", 60]])
})

it("has on each leg the trial of its own series, and of several the furthest", async () => {
  await writeDown(JUDGED, ETHER)
  await writeDown(JUDGED, SOLANA)
  await writeDown(JUDGED, ETHER, SOLANA)
  await judge(barAt(1), 2, 3)
  const read = await bench()
  // The first has its place, and the third has not: what is furthest counts, not what is newest.
  expect(legOf(read, JUDGED, ETHER)).toMatchObject({
    state: "ready",
    because: {
      text: expect.stringContaining("Place 1 on the list") as string,
    },
  })
  // Two that are as far: the newest. It is judged on both of its series at once.
  expect(legOf(read, JUDGED, SOLANA)).toMatchObject({
    state: "candidate",
    needs: [{ have: 3 }, {}, {}, {}],
    because: {
      text: expect.stringMatching(
        /Place 3 on the list.*Its 2 series are judged as one/
      ) as string,
    },
  })
})

it("counts the trades of every run, however many came after", async () => {
  const long = NOW - 20 * DAY
  await trade(ON_PAPER, ETHER, {
    ...{ mode: "paper", bot: "paper", days: 2, endedTs: long },
  })
  for (let n = 0; n < 501; n++)
    await trade(WITH_MONEY, SOLANA, {
      ...{ mode: "paper", bot: "paper", days: 0, endedTs: long + n * 60_000 },
    })
  const read = await bench()
  expect(legOf(read, ON_PAPER, ETHER).arrived.paper).toMatchObject({
    trades: 2,
  })
}, 60_000)

it("links a version that only the store has to what a bot did with it", async () => {
  const rule = { ...RULE, cooldown: 61, maxEntries: 2 }
  await ask("strategy_register", {
    ...{ id: "sample", name: "A sample", thesis: "Made-up markets are kind." },
    contractTypeId: "btc-15m",
  })
  await ask("strategy_version_add", {
    ...{ strategyId: "sample", name: "Waits a minute" },
    body: toBody(rule, "btc-15m"),
  })
  const only = { id: "sample@1", rule }
  const before = (await bench()).legs.find((leg) => leg.version === only.id)
  // Nobody traded or tested it yet, so the pages do not know it.
  expect(before).toMatchObject({ ref: null, series: null })
  await trade(only, ETHER, { mode: "paper", bot: "paper", days: 2 })
  const after = (await bench()).legs.filter((leg) => leg.version === only.id)
  expect(after).toMatchObject([
    {
      ...{ series: ETHER, name: "A sample 1: Waits a minute" },
      ref: expect.stringMatching(/^run:/) as string,
      arrived: { paper: { trades: 2 } },
    },
  ])
  expect(await ask("strategy_read", { strategy: after[0]?.ref })).toBeTruthy()
})

it("has no leg for a bot that nobody gave a strategy, until it is on or trades", async () => {
  // The two bots from before the list are there from the start, without a plan.
  expect((await bench()).legs.flatMap(({ bots }) => bots)).toEqual([])
  await says({ id: "real", side: "real" }, runOf(WITH_MONEY, ETHER, 0.5))
  const read = await bench()
  expect(legOf(read, WITH_MONEY, ETHER)).toMatchObject({
    state: "live",
    bots: [{ id: "real", isOn: true, isRunning: true, stakePercent: 50 }],
  })
})

it("takes what the store says of a version of the code for that version", async () => {
  await takeStrategyCatalog(world.test.db, OWNER, STRATEGIES, NOW)
  await withdrawStrategyVersion(world.test.db, OWNER, JUDGED.id, NOW)
  const rows = (await bench()).legs.filter((leg) => leg.version === JUDGED.id)
  expect(rows).toMatchObject([
    { ref: `version:${JUDGED.id}`, state: "retired" },
  ])
})

it("takes it for the rule of the code where the store has another one under that id", async () => {
  // As bots do (docs/agent.md, "Strategies in the store").
  const other = { rule: RULE, hash: bodyHash(RULE) }
  expect(other.hash).not.toBe(JUDGED.hash)
  const stored = STRATEGIES.map((strategy) => ({
    ...strategy,
    versions: strategy.versions.map((one) =>
      one.id === JUDGED.id ? { ...one, ...other } : one
    ),
  }))
  await takeStrategyCatalog(world.test.db, OWNER, stored, NOW)
  await withdrawStrategyVersion(world.test.db, OWNER, JUDGED.id, NOW)
  await makeBot("Wren", JUDGED, ETHER, { money: "paper" })
  await trade(JUDGED, SOLANA, { mode: "paper", bot: "paper", days: 2 })
  const { legs } = await bench()
  const rows = legs.filter((leg) => leg.version === JUDGED.id)
  // What a bot has and what it traded stand under the rule of the code, and so does the word of the store.
  expect(rows.map(({ series, state }) => [series, state]).sort()).toEqual([
    [ETHER, "paper"],
    [SOLANA, "retired"],
  ])
  for (const { ref } of rows) expect(ref).toBe(`version:${JUDGED.id}`)
})
