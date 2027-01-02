/**
 * The job that writes the log of moves of the bench, on a database and documents of the test.
 * What a move is has its tests in `packages/core/src/bench/moves.test.ts`. Here: the log says
 * what the bench says, two runs at once write once, a storage that is silent moves nothing, and
 * nothing but the log changes. Every bot and number is made up.
 */
import { type BenchMove, newestMoves } from "@ktrader/core/bench/moves"
import { toBody } from "@ktrader/core/strategy/body"
import { CONTRACT_TYPES } from "@ktrader/core/strategy/catalog"
import {
  addStrategyVersion,
  listBenchMoves,
  NO_BENCH_LOG,
  registerExperiment,
  registerStrategy,
} from "@ktrader/db"
import {
  experimentWish,
  strategyWish,
  versionWish,
} from "@ktrader/db/testing/samples"
import { afterEach, expect, it, vi } from "vitest"

import type { StrategyBench } from "./capabilities/bench"
import {
  barAt,
  benchWorld,
  ETHER,
  JUDGED,
  lookAtBench,
  ON_PAPER,
  runOf,
  SOLANA,
  WITH_MONEY,
} from "./testing/bench"
import { NOW, OWNER } from "./testing/tools"

/** The made-up results here lie in the sealed weeks. */
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  JANUARY_TEST_RESULT: "made up",
}))
afterEach(() => vi.restoreAllMocks())

const HOUR = 3_600_000
const { world, says, ask, asPerson, makeBothTell, ...make } = benchWorld()
const { writeDown, judge, trade, makeBot } = make

/** An hour later. */
const look = (): ReturnType<typeof lookAtBench> => {
  world.tools.clock.now += HOUR
  return lookAtBench(world.tools)
}
/** The whole log, the newest first. */
async function log(): Promise<BenchMove[]> {
  const rows = await listBenchMoves(world.test.db, OWNER, {
    ...{ state: null, series: null, kept: [], most: 10_000 },
  })
  if (rows === NO_BENCH_LOG) throw new Error(rows)
  return rows
}
const told = (rows: readonly BenchMove[]) =>
  rows.map(({ version, series, from, to }) => [version, series, from, to])
/** What the page says of each leg, next to what the log says. */
async function expectTheSame(): Promise<StrategyBench> {
  const bench = await asPerson()
  const newest = newestMoves(await log())
  const ofLegs = bench.legs.filter(({ series }) => series !== null)
  expect(
    [...newest.values()]
      .map(({ version, series, to }) => `${version ?? ""} ${series} ${to}`)
      .sort()
  ).toEqual(
    ofLegs
      .map(({ version, series, state }) =>
        [version ?? "", series, state].join(" ")
      )
      .sort()
  )
  return bench
}

it("writes where each leg stands the first time, and then what moved", async () => {
  const { heron } = await makeBothTell()
  const began = await look()
  expect(began).toMatchObject({ did: { state: "looked" }, unread: [] })
  expect(told(await log())).toEqual([
    [WITH_MONEY.id, ETHER, null, "live"],
    [ON_PAPER.id, SOLANA, null, "paper"],
  ])
  await expectTheSame()
  const first = await log()
  expect(first[0]).toMatchObject({
    ...{ hash: WITH_MONEY.hash, by: "bench-moves", at: world.tools.clock.now },
    ...{ n: 1, condition: "real_bot_trades_it", bots: [heron] },
  })

  await look()
  expect(await log()).toEqual(first)

  await writeDown(ON_PAPER, SOLANA)
  await ask("bot_stop", { bot: heron })
  await look()
  expect(told((await log()).slice(0, 2))).toEqual([
    [ON_PAPER.id, SOLANA, "paper", "candidate"],
    [WITH_MONEY.id, ETHER, "live", "idle"],
  ])
  await expectTheSame()

  await judge(barAt(1))
  await look()
  expect((await log())[0]).toMatchObject({
    ...{ version: ON_PAPER.id, from: "candidate", to: "ready", n: 3 },
    ...{ candidate: 1, numbers: { needs: barAt(1) } },
  })
  await expectTheSame()
})

it("moves nothing back when another run saw more while this one read the bench", async () => {
  const { heron } = await makeBothTell()
  await look()
  const first = told(await log())
  const { tools } = world
  const { documents } = await tools.store.list("")
  const old = new Map(
    await Promise.all(
      documents.map(
        async ({ name }) => [name, await tools.store.read(name)] as const
      )
    )
  )
  await ask("bot_stop", { bot: heron })
  // This run reads the bench as it was. Once it has begun to, the other one runs from beginning to end.
  let other: Promise<unknown> | undefined
  const store = {
    ...tools.store,
    read: async (name: string) => {
      other ??= look()
      await other
      return old.get(name) ?? null
    },
  }
  await lookAtBench({
    ...{ ...tools, store },
    bot: async (side) => ({ ...(await tools.bot(side)), store }),
  })
  expect(other).toBeDefined()
  expect(told(await log())).toEqual([
    [WITH_MONEY.id, ETHER, "live", "idle"],
    ...first,
  ])
  await expectTheSame()
})

it("gives a row the time after the bench was read, so it tells of nothing that is younger", async () => {
  await makeBothTell()
  const { store, clock } = world.tools
  const read = store.read.bind(store)
  vi.spyOn(store, "read").mockImplementation((name) => {
    clock.now += 1_000
    return read(name)
  })
  const began = clock.now
  await lookAtBench(world.tools)
  const ended = clock.now
  expect(ended).toBeGreaterThan(began)
  expect((await log()).map(({ at }) => at)).toEqual([ended, ended])
})

it("waits for the stake of a bot with real money that was just started", async () => {
  const heron = await makeBot("Heron", WITH_MONEY, ETHER, {
    ...{ money: "real", series: ETHER, sharePercent: 40 },
  })
  await look()
  expect((await asPerson()).legs.map(({ state }) => state)).toContain("live")
  expect(await log()).toEqual([])
  await says({ id: heron, side: "real" }, runOf(WITH_MONEY, ETHER, 0.04))
  await look()
  expect(told(await log())).toEqual([[WITH_MONEY.id, ETHER, null, "resting"]])
})

it("names the experiment that a strategy of the Lab came from", async () => {
  const { db } = world.test
  const { id: originExperimentId } = experimentWish()
  await registerExperiment(db, OWNER, experimentWish(), NOW)
  const contractTypeId = CONTRACT_TYPES[JUDGED.rule.market]
  const strategy = strategyWish({ contractTypeId, originExperimentId })
  await registerStrategy(db, OWNER, strategy, NOW)
  const body = toBody(JUDGED.rule, contractTypeId)
  expect(
    await addStrategyVersion(db, OWNER, strategy.id, versionWish(1, { body }))
  ).toMatchObject({ added: true })
  await writeDown(JUDGED, ETHER)
  await writeDown(ON_PAPER, ETHER)
  await look()
  const rows = (await log()).map(({ version, experiment }) => [
    version,
    experiment,
  ])
  expect(Object.fromEntries(rows)).toEqual({
    [JUDGED.id]: originExperimentId,
    [ON_PAPER.id]: null,
  })
})

it("writes a change once when two runs see it together", async () => {
  const { heron } = await makeBothTell()
  await look()
  await ask("bot_stop", { bot: heron })
  world.tools.clock.now += HOUR
  await Promise.all([lookAtBench(world.tools), lookAtBench(world.tools)])
  expect(
    (await log()).filter(({ version }) => version === WITH_MONEY.id)
  ).toMatchObject([
    { n: 2, from: "live", to: "idle" },
    { n: 1, from: null, to: "live" },
  ])
})

it("writes nothing that a silent storage only seems to say", async () => {
  await makeBothTell()
  await writeDown(JUDGED, ETHER)
  await look()
  const before = await log()
  expect(before).toHaveLength(3)

  const { store } = world.tools
  const read = store.read.bind(store)
  const down = (isDown: (name: string) => boolean) =>
    vi
      .spyOn(store, "read")
      .mockImplementation((name, ...more) =>
        isDown(name)
          ? Promise.reject(new Error("The storage of the test is down."))
          : read(name, ...more)
      )
  vi.spyOn(console, "error").mockReturnValue(undefined)
  for (const part of ["", "control.json", "status.json", "candidates"]) {
    down((name) => name.includes(part))
    const { unread, left, failed } = await look()
    expect(unread?.length, part).toBeGreaterThan(0)
    expect(left).toContain("The next run looks again.")
    expect(failed).toBeUndefined()
    expect(await log(), part).toEqual(before)
  }
  vi.restoreAllMocks()
  await look()
  expect(await log()).toEqual(before)
  await expectTheSame()
})

it("does nothing where nothing would outlive it, or where it would write is not there", async () => {
  await makeBothTell()
  const { tools } = world
  const store = { ...tools.store, kind: "memory" as const }
  expect((await lookAtBench({ ...tools, store })).did.state).toBe(
    "no_file_storage"
  )
  const none = { ...tools, openDb: () => Promise.resolve(null) }
  const { did, missing, unread } = await lookAtBench(none)
  expect({ did, missing }).toEqual({
    did: { state: "no_database" },
    missing: ["database"],
  })
  // It did not look, which is not the same as having read everything.
  expect(unread).toBeUndefined()
  expect(await log()).toEqual([])
})

it("says nothing of how many moves there were, which could tell of a sealed candidate", async () => {
  await makeBothTell()
  const some = await look()
  const none = await look()
  expect(await log()).toHaveLength(2)
  const said = ({ did, left }: typeof some) => ({ did, left })
  expect(said(some)).toEqual(said(none))
})

/** Every row of every table but the log, and every document with its version. */
async function everythingElse(): Promise<Record<string, unknown>> {
  const { postgres } = world.test
  const tables = await postgres.query<{ name: string }>(
    "select tablename as name from pg_tables where schemaname = 'ktrader' and tablename <> 'bench_moves' order by 1"
  )
  const all: Record<string, unknown> = {}
  for (const { name } of tables.rows)
    all[name] = (
      await postgres.query(
        `select to_jsonb(t)::text as row from ktrader."${name}" t order by 1`
      )
    ).rows
  const { documents } = await world.tools.store.list("")
  const bodies = await Promise.all(
    documents.map(async ({ name }) => [
      name,
      new TextDecoder().decode((await world.tools.store.read(name))?.body),
    ])
  )
  return { ...all, documents, bodies }
}

it("changes no bot, stake, setting, order or anything else but the log", async () => {
  const { heron, wren } = await makeBothTell()
  const real = { id: heron, side: "real" } as const
  await says(real, runOf(WITH_MONEY, ETHER, 0.35))
  await says({ id: wren, side: "paper" }, runOf(ON_PAPER, SOLANA, 1))
  await trade(WITH_MONEY, ETHER, { mode: "live", bot: heron, days: 3 })
  await trade(ON_PAPER, SOLANA, { mode: "paper", bot: wren, days: 3 })
  await writeDown(JUDGED, ETHER)
  const { store } = world.tools
  const writes = (["write", "compareAndSwap", "remove"] as const).map((name) =>
    vi.spyOn(store, name)
  )
  /** The whole job, with a stake that its results take away and give back. */
  const states: (string | undefined)[] = []
  for (const share of [0.35, 0.04, 0.35]) {
    await says(real, runOf(WITH_MONEY, ETHER, share))
    for (const write of writes) write.mockClear()
    const before = await everythingElse()
    expect(JSON.stringify(before)).toContain(heron)
    await look()
    expect(await everythingElse()).toEqual(before)
    for (const write of writes) expect(write).not.toHaveBeenCalled()
    states.push((await log())[0]?.to)
  }
  // It did its work each time.
  expect(states).toEqual(["live", "resting", "live"])
})
