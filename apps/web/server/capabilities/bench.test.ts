/**
 * `bench_read` as an agent gets it: from stored documents and rows to the state of each leg.
 * Every bot, number and result here is made up. The rule for the states has its own test
 * (`packages/core/src/bench/leg-state.test.ts`), and so have the joins (`bench-joins.test.ts`)
 * and what could not be read (`bench-unread.test.ts`).
 */
import { type CatalogVersion, STRATEGIES } from "@ktrader/core/strategy/catalog"
import {
  type DocumentStore,
  registerExperiment,
  retireStrategy,
  withdrawStrategyVersion,
} from "@ktrader/db"
import { takeStrategyCatalog } from "@ktrader/db/strategy-catalog"
import { experimentWish } from "@ktrader/db/testing/samples"
import { SEALED_WORDS } from "@ktrader/live/jobs/seal"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"
import { beforeEach, expect, it, vi } from "vitest"

import {
  barAt,
  benchWorld,
  BITCOIN,
  catalogVersion,
  ETHER,
  JUDGED,
  legOf,
  ON_NO_BOT,
  ON_PAPER,
  runOf,
  SOLANA,
  WITH_MONEY,
} from "../testing/bench"
import { invokeWithWhy as invoke } from "../testing/invoke"
import { NOW, OWNER, testTools } from "../testing/tools"
import { forModel } from "./invoke"

/** The made-up results here lie in the sealed weeks, so the seal is lifted. A test that shuts it sets null. */
const seal = vi.hoisted(() => ({ result: "made up" as string | null }))
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
beforeEach(() => void (seal.result = "made up"))

const DAY = 86_400_000

const { world, says, ask, bench, asPerson, makeBot, makeBoth, ...make } =
  benchWorld()
const { writeDown, judge, trade } = make

const documentsOf = async (store: DocumentStore) => {
  const { documents } = await store.list("")
  return Promise.all(
    documents.map(async ({ name, etag }) => [
      ...[name, etag],
      new TextDecoder().decode((await store.read(name))?.body),
    ])
  )
}

it("gives each leg its state from one paper bot, one bot with real money and a candidate", async () => {
  await makeBoth()
  await writeDown(JUDGED, ETHER)
  await judge(2.5)
  const read = await bench()

  expect(read.problems).toEqual([])
  const paper = legOf(read, ON_PAPER, SOLANA)
  expect(paper).toMatchObject({
    ...{ ref: `version:${ON_PAPER.id}`, contracts: "Solana", state: "paper" },
    because: {
      text: '"Wren" has it on paper. It has given no report yet that can be read.',
    },
    bots: [{ name: "Wren", money: "paper", isOn: true, isRunning: false }],
    arrived: { paper: null, real: null },
  })
  const live = legOf(read, WITH_MONEY, ETHER)
  expect(live).toMatchObject({
    state: "live",
    // Its program has not told of a run yet, so nobody knows its stake. That is not zero.
    bots: [{ name: "Heron", money: "real", stakePercent: null }],
  })
  const candidate = legOf(read, JUDGED, ETHER)
  expect(candidate.state).toBe("candidate")
  expect(candidate.needs[0]).toEqual({
    text: "Evidence for the judge",
    ...{ have: 2.5, want: barAt(1) },
  })
  // A version on no bot has one row, without a series.
  expect(read.legs.filter((leg) => leg.version === ON_NO_BOT.id)).toMatchObject(
    [
      {
        ...{ series: null, contracts: null, state: "idle", expected: null },
        because: { text: "It is on no bot." },
      },
    ]
  )

  // The furthest first, and the counts are of the same legs.
  expect(read.legs.slice(0, 2).map(({ state }) => state)).toEqual([
    "live",
    "candidate",
  ])
  expect(read.totals.states).toMatchObject({ live: 1, ready: 0, candidate: 1 })
  expect(read.totals.legs).toBe(read.legs.length)
  expect(read.found).toBe(read.legs.length)
  expect(read.series).toEqual(
    [...new Set(read.legs.flatMap(({ series }) => series ?? []))].sort()
  )
})

it("is ready once the judge said yes", async () => {
  await writeDown(JUDGED, ETHER)
  await judge(barAt(1))
  expect(legOf(await bench(), JUDGED, ETHER).state).toBe("ready")
})

it("tells the stake that the bot says, and rests a leg whose results took it away", async () => {
  const { heron } = await makeBoth()
  const at = (share: number) =>
    says({ id: heron, side: "real" }, runOf(WITH_MONEY, ETHER, share))
  await at(0.35)
  expect(legOf(await bench(), WITH_MONEY, ETHER)).toMatchObject({
    state: "live",
    bots: [
      {
        ...{ isRunning: true, stakePercent: 35, stakeBeganAtPercent: 100 },
        whyTheStake: "As the bot says.",
      },
    ],
  })
  await at(0.04)
  expect(legOf(await bench(), WITH_MONEY, ETHER)).toMatchObject({
    state: "resting",
    needs: [{ have: 4, want: 10 }],
  })
})

it("keeps what arrived on paper apart from real money, and what the test expects apart from both", async () => {
  const { wren } = await makeBoth()
  await trade(ON_PAPER, SOLANA, {
    ...{ mode: "paper", bot: wren, days: 4 },
  })
  await trade(ON_PAPER, SOLANA, {
    ...{ mode: "live", bot: "real", days: 1 },
  })
  await saveStrategies(world.tools.store, OWNER, SOLANA, {
    through: NOW,
    versions: [
      {
        ...{ hash: ON_PAPER.hash, from: NOW - 10 * DAY },
        days: sampleDays(NOW, 10, 20, 6_000, (day) => 13 + (day % 2)),
      },
    ],
  })
  const read = await bench()
  const leg = legOf(read, ON_PAPER, SOLANA)
  expect(leg.arrived.paper).toMatchObject({ trades: 4, days: 4 })
  expect(leg.arrived.paper?.plusOrMinusCents).toBeGreaterThan(0)
  // One day cannot say how far chance moves it.
  expect(leg.arrived.real).toMatchObject({
    ...{ trades: 1, days: 1, plusOrMinusCents: null },
  })
  expect(leg.expected).toMatchObject({
    ...{ from: "followed_days", trades: 200, days: 10 },
  })
  expect(read.totals.arrived).toMatchObject({
    paper: { traded: 1 },
    real: { traded: 1, aboveZero: 0 },
  })
})

it("keeps a leg that a bot traded before and that is on no bot now", async () => {
  await trade(ON_PAPER, ETHER, {
    ...{ mode: "paper", bot: "paper", days: 2 },
  })
  expect(legOf(await bench(), ON_PAPER, ETHER)).toMatchObject({
    ...{ state: "idle", arrived: { paper: { trades: 2 } } },
  })
})

it("retires a version that was withdrawn, given up or deleted, unless a bot has it", async () => {
  await makeBoth()
  await takeStrategyCatalog(world.test.db, OWNER, STRATEGIES, NOW)
  await withdrawStrategyVersion(world.test.db, OWNER, ON_NO_BOT.id, NOW)
  await retireStrategy(
    world.test.db,
    OWNER,
    ON_PAPER.strategyId,
    "Made up.",
    NOW
  )
  const other = catalogVersion("learned-odds@3")
  await ask("strategy_delete", { strategies: [`version:${other.id}`] })
  const read = await bench()
  const rowOf = ({ id }: CatalogVersion) =>
    read.legs.find((leg) => leg.version === id)
  expect(rowOf(ON_NO_BOT)).toMatchObject({
    ...{ state: "retired", because: { text: "This version was withdrawn." } },
  })
  expect(rowOf(other)).toMatchObject({
    state: "retired",
    because: { text: "It was deleted from the lists of strategies." },
  })
  expect(legOf(read, ON_PAPER, SOLANA)).toMatchObject({
    state: "paper",
    also: [{ text: "Its strategy was given up. Made up." }],
  })
})

it("filters by state and by series, and counts every leg all the same", async () => {
  await makeBoth()
  const all = await bench()
  const live = await bench({ state: "live" })
  expect(live.legs).toHaveLength(1)
  const ether = await bench({ series: ETHER })
  expect(new Set(ether.legs.map(({ series }) => series))).toEqual(
    new Set([ETHER])
  )
  for (const read of [live, ether]) expect(read.totals).toEqual(all.totals)
  const few = await bench({ most: 2 })
  expect(few.legs).toEqual(all.legs.slice(0, 2))
  expect(few.found).toBe(all.legs.length)
  expect(await bench({ series: "KXNOTHING" })).toMatchObject({
    ...{ found: 0, legs: [] },
  })
})

it("counts the experiments without making a leg of them", async () => {
  expect((await bench()).experiments).toEqual({ planned: 0, running: 0 })
  await registerExperiment(world.test.db, OWNER, experimentWish(), NOW)
  expect((await bench()).experiments).toEqual({ planned: 1, running: 0 })
  world.asker = { ...world.asker, tools: testTools() }
  // Nobody can count them without a database, and that is not zero.
  expect((await bench()).experiments).toBe(null)
})

it("tells an agent nothing of a trial on sealed markets, and the owner all of it", async () => {
  await writeDown(JUDGED, BITCOIN)
  await judge(barAt(1))
  seal.result = null
  const agent = await bench()
  const leg = legOf(agent, JUDGED, BITCOIN)
  expect(agent.sealed).toBe(SEALED_WORDS)
  expect(leg.state).toBe("candidate")
  expect(leg.because.text).toContain(SEALED_WORDS)
  expect(leg.needs[0]).toMatchObject({ have: null, want: 1 })
  expect(agent.totals.states.ready).toBe(0)

  const owner = await asPerson()
  expect(owner).not.toHaveProperty("sealed")
  expect(legOf(owner, JUDGED, BITCOIN).state).toBe("ready")
})

it("shows the page of the Lab the same as an agent", async () => {
  const { wren } = await makeBoth()
  await writeDown(JUDGED, ETHER)
  await judge(2.5)
  await trade(ON_PAPER, SOLANA, {
    ...{ mode: "paper", bot: wren, days: 3 },
  })
  expect(await asPerson()).toEqual(await bench())
})

it("gives an agent no test of sealed days, and the owner all of them", async () => {
  await makeBot("Wren", ON_PAPER, BITCOIN, { money: "paper" })
  await saveStrategies(world.tools.store, OWNER, BITCOIN, {
    through: NOW,
    versions: [
      {
        ...{ hash: ON_PAPER.hash, from: NOW - 5 * DAY },
        days: sampleDays(NOW, 5, 20, 6_000, () => 13),
      },
    ],
  })
  seal.result = null
  expect(legOf(await bench(), ON_PAPER, BITCOIN).expected).toBeNull()
  expect(legOf(await asPerson(), ON_PAPER, BITCOIN).expected).toMatchObject({
    ...{ trades: 100, days: 5 },
  })
})

it("writes nothing, and no bot has other commands after it", async () => {
  await makeBoth()
  await writeDown(JUDGED, ETHER)
  await judge(2)
  const before = await documentsOf(world.tools.store)
  expect(before.length).toBeGreaterThan(4)
  const first = await bench()
  expect(await bench()).toEqual(first)
  await asPerson()
  expect(await documentsOf(world.tools.store)).toEqual(before)
})

it("names a rule that is no version, and says in the answer for a model nothing that is undefined", async () => {
  const { rule } = JUDGED
  await ask("candidate_write", {
    rule: { ...rule, cooldown: rule.cooldown + 61 },
    series: [ETHER],
    claim: "A rule that is in no catalog.",
  })
  const [leg] = (await bench({ state: "candidate" })).legs
  expect(leg).toMatchObject({
    ...{ ref: null, version: null, name: "A rule of your own" },
  })
  const answer = await invoke("bench_read", {}, world.asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  expect(forModel("bench_read", answer.value)).not.toMatch(/undefined|NaN/)
})
