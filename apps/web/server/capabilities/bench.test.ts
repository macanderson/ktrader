/**
 * `bench_read` as an agent gets it: from stored documents and rows to the state of each leg.
 * Every bot, number and result here is made up. The rule for the states has its own test
 * (`packages/core/src/bench/leg-state.test.ts`).
 */
import { planFor } from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
import {
  type CatalogVersion,
  findVersion,
  STRATEGIES,
} from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import { candidateBar } from "@ktrader/core/watch/candidate"
import { startJudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import type { JudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import {
  botFolder,
  type Db,
  type DocumentStore,
  ownerOfBot,
  readBotList,
  registerExperiment,
  retireStrategy,
  saveBotHistory,
  withdrawStrategyVersion,
  writeBotStatus,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { outcomes } from "@ktrader/db/schema"
import { takeStrategyCatalog } from "@ktrader/db/strategy-catalog"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { experimentWish, fill, outcome, run } from "@ktrader/db/testing/samples"
import { readCandidateList } from "@ktrader/live/candidate-store"
import {
  CANDIDATES_ACCEPTED,
  candidateTestsDocument,
  startCandidateTests,
} from "@ktrader/live/candidate-tests"
import { SEALED_WORDS } from "@ktrader/live/jobs/seal"
import { saveFirstDays } from "@ktrader/live/testing/candidate-days"
import { sampleDays, saveStrategies } from "@ktrader/live/testing/strategies"
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"

import { readLabBench } from "../../lib/lab/bench/load"
import { invokeWithWhy as invoke } from "../testing/invoke"
import {
  botStatus,
  NOW,
  OWNER,
  type TestTools,
  testTools,
} from "../testing/tools"
import type { StrategyBench } from "./bench"
import { type Asker, forModel } from "./invoke"

/** The made-up results here lie in the sealed weeks, so the seal is lifted. A test that shuts it sets null. */
const seal = vi.hoisted(() => ({ result: "made up" as string | null }))
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))

/** What the program on the server says of a bot. */
type Said = Parameters<typeof writeBotStatus>[2]

const HOUR = 3_600_000
const DAY = 24 * HOUR
const BITCOIN = "KXBTC15M"
const ETHER = "KXETH15M"
const SOLANA = "KXSOL15M"

const version = (id: string): CatalogVersion => {
  const found = findVersion(id)
  if (!found) throw new Error(`The catalog has no ${id}. Take another one.`)
  return found
}
const ON_PAPER = version("above-98@1")
const WITH_MONEY = version("learned-odds@4")
const JUDGED = version("learned-odds@2")
const ON_NO_BOT = version("learned-odds@1")

let test: TestDatabase
let tools: TestTools
let asker: Asker
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())
beforeEach(async () => {
  seal.result = "made up"
  await startOver(test)
  tools = testTools(OWNER, () => Promise.resolve(test.db))
  asker = { viewer: OWNER, tools, via: "cli", conversation: null }
  await saveFirstDays(tools.store)
  // A program on the server that reads the list, so that bots can be made.
  for (const side of ["real", "paper"] as const)
    await writeBotStatus(
      tools.store,
      ownerOfBot(OWNER, { id: side, side }),
      statusOf(side === "real" ? "live" : "paper")
    )
})

const statusOf = (mode: "live" | "paper", more: Partial<Said> = {}): Said => ({
  ...botStatus(mode),
  ...{ engine: ENGINE_VERSION, grows: true, sets: true, shares: true },
  listed: true,
  ...more,
})
const ask = async (name: string, input: object): Promise<unknown> => {
  const answer = await invoke(name, input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value.value
}
const bench = async (input: object = {}): Promise<StrategyBench> =>
  (await ask("bench_read", { most: 500, ...input })) as StrategyBench
const legOf = ({ legs }: StrategyBench, { id }: CatalogVersion, on: string) => {
  const leg = legs.find((one) => one.version === id && one.series === on)
  if (!leg) throw new Error(`The bench has no leg of ${id} on ${on}.`)
  return leg
}

const makeBot = async (
  name: string,
  { id }: CatalogVersion,
  series: string,
  more: object
): Promise<string> => {
  await ask("bot_create", {
    ...{
      name,
      strategies: [{ strategy: `version:${id}`, markets: [{ series }] }],
    },
    ...more,
  })
  const list = await readBotList(tools.store, OWNER)
  return list?.bots.find((bot) => bot.name === name)?.id ?? ""
}
/** One bot on paper and one with real money, both started. */
const makeBoth = async () => ({
  wren: await makeBot("Wren", ON_PAPER, SOLANA, { money: "paper" }),
  heron: await makeBot("Heron", WITH_MONEY, ETHER, {
    ...{ money: "real", series: ETHER, sharePercent: 40 },
  }),
})
const writeDown = ({ rule }: CatalogVersion, series: string) =>
  ask("candidate_write", {
    ...{ rule, series: [series] },
    claim: "It makes more than nothing a contract.",
  })

/** What the judge keeps for the first entry, which is at `wealth`. */
async function judgeAt(wealth: number, isEarned = false): Promise<void> {
  const [entry] = (await readCandidateList(tools.store)).entries
  if (!entry) throw new Error("Nothing was written down.")
  const began = startJudgedCandidate(entry, null)
  const parts = began.test.parts.map(() => wealth)
  const ts = NOW + HOUR
  const one: JudgedCandidate = {
    ...began,
    last: ts,
    test: { parts, seen: 30, refused: 0 },
    ...(isEarned && {
      earned: { ts, found: 0, isNew: true, wealth, bar: BAR },
    }),
  }
  await candidateTestsDocument.save(tools.store, {
    ...startCandidateTests(),
    through: Date.UTC(2026, 11, 30),
    judged: [one],
  })
}
const BAR = candidateBar(1, 0, CANDIDATES_ACCEPTED)

/** One contract on each of these days, every one of them won or none. */
async function tradesOf(
  db: Db,
  { rule }: CatalogVersion,
  series: string,
  { mode, bot, days }: { mode: "paper" | "live"; bot: string; days: number }
): Promise<void> {
  const began = NOW - days * DAY
  const tickers = Array.from(
    { length: days },
    (_, n) => `${series}-${mode.toUpperCase()}-${n.toString()}`
  )
  const id = newRunId(mode === "live", began, bot)
  const at = (n: number) => began + n * DAY
  await saveBotHistory(db, OWNER, {
    run: run({
      id,
      mode,
      plan: planFor(rule),
      startedTs: began,
      updatedTs: NOW,
    }),
    fills: tickers.map((ticker, n) => fill({ id: ticker, ticker, ts: at(n) })),
  })
  await db.insert(outcomes).values(
    tickers.map((ticker, n) => ({
      ...outcome({ ticker, closeTs: at(n) + HOUR, result: "yes" }),
      recordedTs: NOW,
    }))
  )
}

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
  await judgeAt(2.5)
  const read = await bench()

  expect(read.problems).toEqual([])
  const paper = legOf(read, ON_PAPER, SOLANA)
  expect(paper).toMatchObject({
    ...{ ref: `version:${ON_PAPER.id}`, contracts: "Solana", state: "paper" },
    because: { text: '"Wren" has it on paper.' },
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
    ...{ have: 2.5, want: BAR },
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
  await judgeAt(BAR, true)
  expect(legOf(await bench(), JUDGED, ETHER).state).toBe("ready")
})

it("tells the stake that the bot says, and rests a leg whose results took it away", async () => {
  const { heron } = await makeBoth()
  const markets = [{ series: ETHER, share: 1 }]
  const says = (share: number) =>
    writeBotStatus(
      tools.store,
      ownerOfBot(OWNER, { id: heron, side: "real" }),
      statusOf("live", {
        ...{ state: "running", runId: "r" },
        legs: [
          {
            ...{ id: "s1", strategy: WITH_MONEY.hash, markets },
            ...{ pnl: 0, fees: 0 },
            edge: {
              ...{ share, measured: share, orders: 9, contracts: 900 },
              ...{ expected: 10, made: 1, follows: true },
              sentence: "As the bot says.",
            },
          },
        ],
      })
    )
  await says(0.35)
  expect(legOf(await bench(), WITH_MONEY, ETHER)).toMatchObject({
    state: "live",
    bots: [
      {
        ...{ isRunning: true, stakePercent: 35, stakeBeganAtPercent: 100 },
        whyTheStake: "As the bot says.",
      },
    ],
  })
  await says(0.04)
  expect(legOf(await bench(), WITH_MONEY, ETHER)).toMatchObject({
    state: "resting",
    needs: [{ have: 4, want: 10 }],
  })
})

it("keeps what arrived on paper apart from real money, and what the test expects apart from both", async () => {
  const { wren } = await makeBoth()
  await tradesOf(test.db, ON_PAPER, SOLANA, {
    ...{ mode: "paper", bot: wren, days: 4 },
  })
  await tradesOf(test.db, ON_PAPER, SOLANA, {
    ...{ mode: "live", bot: "real", days: 1 },
  })
  await saveStrategies(tools.store, OWNER, SOLANA, {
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
  await tradesOf(test.db, ON_PAPER, ETHER, {
    ...{ mode: "paper", bot: "paper", days: 2 },
  })
  expect(legOf(await bench(), ON_PAPER, ETHER)).toMatchObject({
    ...{ state: "idle", arrived: { paper: { trades: 2 } } },
  })
})

it("retires a version that was withdrawn, given up or deleted, unless a bot has it", async () => {
  await makeBoth()
  await takeStrategyCatalog(test.db, OWNER, STRATEGIES, NOW)
  await withdrawStrategyVersion(test.db, OWNER, ON_NO_BOT.id, NOW)
  await retireStrategy(test.db, OWNER, ON_PAPER.strategyId, "Made up.", NOW)
  const other = version("learned-odds@3")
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
  await registerExperiment(test.db, OWNER, experimentWish(), NOW)
  expect((await bench()).experiments).toEqual({ planned: 1, running: 0 })
  const without = testTools()
  asker = { ...asker, tools: without }
  // Nobody can count them without a database, and that is not zero.
  expect((await bench()).experiments).toBe(null)
})

it("tells an agent nothing of a trial on sealed markets, and the owner all of it", async () => {
  await writeDown(JUDGED, BITCOIN)
  await judgeAt(BAR, true)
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
  await judgeAt(2.5)
  await tradesOf(test.db, ON_PAPER, SOLANA, {
    ...{ mode: "paper", bot: wren, days: 3 },
  })
  expect(await asPerson()).toEqual(await bench())
})

/** As the page of the Lab asks: every leg, for a person. */
async function asPerson(): Promise<StrategyBench> {
  const [paper, real] = await Promise.all([
    tools.bot("paper"),
    tools.bot("real"),
  ])
  const read = await readLabBench({
    paper: { ...paper, caller: "person" },
    real: { ...real, caller: "person" },
  })
  if (!read.ok) throw new Error(read.problem)
  return read.value
}

it("gives an agent no test of sealed days, and the owner all of them", async () => {
  await makeBot("Wren", ON_PAPER, BITCOIN, { money: "paper" })
  await saveStrategies(tools.store, OWNER, BITCOIN, {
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
  await judgeAt(2)
  const before = await documentsOf(tools.store)
  expect(before.length).toBeGreaterThan(4)
  const first = await bench()
  expect(await bench()).toEqual(first)
  await asPerson()
  expect(await documentsOf(tools.store)).toEqual(before)
})

it("says what it could not read, and shows the rest", async () => {
  const { wren } = await makeBoth()
  const owner = ownerOfBot(OWNER, { id: wren, side: "paper" })
  await tools.store.write(`${botFolder(owner)}control.json`, "not json")
  await tools.store.write("watch/candidates.json", "not json")
  const read = await bench()
  expect(read.problems).toHaveLength(3)
  expect(read.problems[0]).toMatch(/commands of the bot "Wren"/)
  expect(legOf(read, WITH_MONEY, ETHER).state).toBe("live")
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
  const answer = await invoke("bench_read", {}, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  expect(forModel("bench_read", answer.value)).not.toMatch(/undefined|NaN/)
})
