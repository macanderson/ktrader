/**
 * What `bench_read` tells an agent of the log of moves while a candidate on sealed markets is on
 * the list. Two worlds have a database and documents each, and the same bots. They differ in the
 * rounds of the sealed candidate and in what the judge made of them, and the real job
 * (`../bench-moves-job.ts`) writes the log of each along the way. To an agent every answer has to
 * be the same in both, letter for letter. The rule has its own test:
 * `packages/live/src/bench-moves-sealed.test.ts`.
 */
import { benchLegKey } from "@ktrader/core/bench/moves"
import {
  listBenchMoves,
  NO_BENCH_LOG,
  ownerOfBot,
  writeBotStatus,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import {
  MOVES_TELL_OF_SEALED,
  SINCE_TELLS_OF_SEALED,
} from "@ktrader/live/bench-moves-sealed"
import { entryCountsFrom } from "@ktrader/live/candidate-door"
import { readCandidateList } from "@ktrader/live/candidate-store"
import { saveFirstDays } from "@ktrader/live/testing/candidate-days"
import { writeSealedWorlds } from "@ktrader/live/testing/sealed-worlds"
import { afterAll, beforeAll, expect, it, vi } from "vitest"

import { readLabBench } from "../../lib/lab/bench/load"
import { catalogVersion, ETHER, lookAtBench, statusOf } from "../testing/bench"
import { invokeWithWhy } from "../testing/invoke"
import { OWNER, type TestTools, testTools } from "../testing/tools"
import type { StrategyBench } from "./bench"
import type { Asker } from "./invoke"

vi.mock("@ktrader/live/jobs/seal-lifted", () => ({ JANUARY_TEST_RESULT: null }))

const HOUR = 3_600_000
const SEALED_SERIES = "KXBTC15M"
/** Rules of the catalog, so that the bench has a leg for each candidate. */
const VERSIONS = [
  "learned-odds@1",
  "learned-odds@2",
  "late-favorite@1",
  "above-98@1",
].map(catalogVersion)

const databases: TestDatabase[] = []
beforeAll(async () => {
  for (const _ of [1, 2]) {
    const test = await openTestDatabase()
    await ensureSchema(test.db)
    databases.push(test)
  }
})
afterAll(() => Promise.all(databases.map((test) => test.close())))

interface World {
  asker: Asker
  tools: TestTools
  /** What an agent was told after each look of the job, letter for letter. */
  agent: string[]
  last: StrategyBench | null
}

async function newWorld(test: TestDatabase): Promise<World> {
  await startOver(test)
  const tools = testTools(OWNER, () => Promise.resolve(test.db))
  const world: World = {
    asker: { viewer: OWNER, tools, via: "cli", conversation: null },
    ...{ tools, agent: [], last: null },
  }
  await writeBotStatus(
    tools.store,
    ownerOfBot(OWNER, { id: "paper", side: "paper" }),
    statusOf("paper")
  )
  // One rule that no list names, and one that the judge may have too.
  for (const [name, version] of [
    ["Wren", "learned-odds@4"],
    ["Finch", "learned-odds@1"],
  ] as const)
    await asked(world, "bot_create", {
      ...{ name, money: "paper" },
      strategies: [
        { strategy: `version:${version}`, markets: [{ series: ETHER }] },
      ],
    })
  return world
}

async function asked(
  { asker }: World,
  name: string,
  input: object
): Promise<unknown> {
  const answer = await invokeWithWhy(name, input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value.value
}

it("leaves out nothing of a rule on open markets before markets count for the one on sealed markets", async () => {
  const world = await newWorld(databases[0] as TestDatabase)
  const { clock, store } = world.tools
  await saveFirstDays(store)
  const [open, sealed] = VERSIONS
  for (const [version, series] of [
    [open, ETHER],
    [sealed, SEALED_SERIES],
  ] as const)
    await asked(world, "candidate_write", {
      ...{ rule: version?.rule, series: [series] },
      claim: "It makes more than nothing a contract.",
    })
  const ofOpen = async () => {
    const read = (await asked(world, "bench_read", {
      most: 500,
    })) as StrategyBench
    expect(read.movesNote).toBe(MOVES_TELL_OF_SEALED)
    return read.legs.find(
      ({ version, series }) => version === open?.id && series === ETHER
    )
  }
  const countsFrom = entryCountsFrom({ ts: clock.now, series: [SEALED_SERIES] })
  clock.now += HOUR
  await lookAtBench(world.tools)
  const at = new Date(clock.now).toISOString()
  // To the last moment before.
  for (const now of [clock.now, countsFrom - 1]) {
    clock.now = now
    expect(await ofOpen()).toMatchObject({
      ...{ state: "candidate", since: { at, isFirstSeen: true } },
      whyNoSince: null,
    })
  }
  clock.now = countsFrom
  expect(await ofOpen()).toMatchObject({
    ...{ state: "candidate", since: null },
    whyNoSince: SINCE_TELLS_OF_SEALED,
  })
})

/** Every leg, and what the filters give: they could tell of a row that the whole answer leaves out. */
const QUESTIONS = [
  { most: 500 },
  { most: 0, state: "ready" },
  { most: 0, state: "candidate" },
  { most: 0, series: SEALED_SERIES },
]

async function lookIn(world: World, now: number): Promise<void> {
  world.tools.clock.now = now
  await lookAtBench(world.tools)
  world.tools.clock.now = now + HOUR / 2
  const answers: unknown[] = []
  for (const question of QUESTIONS)
    answers.push(await asked(world, "bench_read", question))
  world.agent.push(JSON.stringify(answers))
  world.last = answers[0] as StrategyBench
}

async function toOwner({ tools }: World): Promise<StrategyBench> {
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

/**
 * Picked: in the first two only the sealed candidate stands elsewhere at a look of the job, and
 * in the others one on open markets too, whose bar had fallen. `seen.open` counts those.
 */
const SEEDS = [3, 6, 13, 18, 20, 30, 35, 43, 47, 61]

/** The log of rules on the list whose markets are all open, whole and as it was written. */
async function openRows({ tools }: World, test: TestDatabase): Promise<string> {
  const { entries } = await readCandidateList(tools.store)
  const legsOf = (isSealed: boolean): Set<string> =>
    new Set(
      entries
        .filter(({ series }) => series.includes(SEALED_SERIES) === isSealed)
        .flatMap(({ bodyHash: hash, series }) =>
          series.map((one) => benchLegKey({ hash, series: one }))
        )
    )
  const [sealed, open] = [legsOf(true), legsOf(false)]
  const rows = await listBenchMoves(test.db, OWNER, {
    ...{ state: null, series: null, kept: [], most: 10_000 },
  })
  if (rows === NO_BENCH_LOG) throw new Error(rows)
  return JSON.stringify(
    rows.filter((row) => {
      const key = benchLegKey(row)
      return open.has(key) && !sealed.has(key)
    })
  )
}

it("tells an agent the same of worlds that differ in the sealed rounds alone, along the whole way", async () => {
  const pairs: {
    told: string[][]
    last: StrategyBench
    owner: StrategyBench[]
    open: string[]
  }[] = []
  for (const seed of SEEDS) {
    const worlds = await Promise.all(databases.map(newWorld))
    await writeSealedWorlds(
      worlds.map(({ tools }) => tools.store),
      {
        seed,
        rules: VERSIONS.map(({ rule }) => rule),
        look: async (store, now) => {
          const world = worlds.find(({ tools }) => tools.store === store)
          if (!world) throw new Error("No world has this store.")
          await lookIn(world, now)
        },
      }
    )
    const last = worlds[0]?.last
    if (!last) throw new Error("No world.")
    pairs.push({
      told: worlds.map(({ agent }) => agent),
      last,
      owner: await Promise.all(worlds.map(toOwner)),
      open: await Promise.all(
        databases.map((test, at) => openRows(worlds[at] as World, test))
      ),
    })
  }
  // First, and for every pair: this is what the test is for.
  const unlike = pairs.flatMap(({ told: [one, other] }, at) =>
    JSON.stringify(one) === JSON.stringify(other) ? [] : [SEEDS[at]]
  )
  expect(
    unlike,
    "The seeds of the worlds that an agent can tell apart"
  ).toEqual([])

  const seen = {
    differ: 0,
    open: 0,
    told: 0,
    hidden: 0,
    sinceTold: 0,
    sinceKept: 0,
  }
  for (const { told, last, owner, open } of pairs) {
    if (open[0] !== open[1]) seen.open++
    expect(told[0]?.length).toBeGreaterThan(5)
    const [moves, others] = owner.map((one) => one.moves ?? [])
    if (JSON.stringify(moves) !== JSON.stringify(others)) seen.differ++
    // To the owner nothing is left out, and nothing is said of it.
    expect(owner.map(({ movesNote }) => movesNote)).toEqual([null, null])
    expect(last.movesNote).toBe(MOVES_TELL_OF_SEALED)
    seen.told += last.moves?.length ?? 0
    const ofAgent = new Set(last.moves?.map((move) => JSON.stringify(move)))
    seen.hidden += (moves ?? []).filter(
      (move) => !ofAgent.has(JSON.stringify(move))
    ).length
    for (const { series, since, whyNoSince } of last.legs)
      if (since) seen.sinceTold++
      else if (series !== null) {
        expect(whyNoSince).toBe(SINCE_TELLS_OF_SEALED)
        seen.sinceKept++
      }
  }
  // None of these is worth much where a part of it never comes up.
  expect(seen.differ).toBeGreaterThan(5)
  expect(seen.open).toBeGreaterThan(5)
  for (const part of ["told", "hidden", "sinceTold", "sinceKept"] as const)
    expect(seen[part], part).toBeGreaterThan(5)
})
