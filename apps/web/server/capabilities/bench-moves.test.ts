/**
 * The log of moves as `bench_read` and the page tell it: the last ten, since when each leg stands
 * where it does, and what is said when that is not known. What a move is: the tests of
 * `@ktrader/core/bench/moves`. What an agent may not hear: `bench-moves-sealed.test.ts`.
 */
import type { BenchMove } from "@ktrader/core/bench/moves"
import { addBenchMoves } from "@ktrader/db"
import { benchMove } from "@ktrader/db/testing/samples"
import { MOVES_WAIT_FOR_LIST } from "@ktrader/live/bench-moves-sealed"
import { sql } from "drizzle-orm"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  barAt,
  benchWorld,
  ETHER,
  JUDGED,
  legOf,
  lookAtBench,
  ON_NO_BOT,
  ON_PAPER,
  SOLANA,
  WITH_MONEY,
} from "../testing/bench"
import { OWNER } from "../testing/tools"
import type { StrategyBench } from "./bench"

const seal = vi.hoisted(() => ({ result: "made up" as string | null }))
/** The made-up results here lie in the sealed weeks. */
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
afterEach(() => {
  vi.restoreAllMocks()
  seal.result = "made up"
})

const HOUR = 3_600_000
const { world, ask, bench, asPerson, makeBothTell, ...make } = benchWorld()
const { writeDown, judge } = make

/** The job looks an hour later. Gives the moment as the answer names it. */
async function look(): Promise<string> {
  world.tools.clock.now += HOUR
  await lookAtBench(world.tools)
  return new Date(world.tools.clock.now).toISOString()
}
const told = ({ moves }: StrategyBench) =>
  moves?.map(({ version, series, from, to }) => [version, series, from, to])

describe("the moves", () => {
  it("are told newest first with their reasons, to an agent as on the page", async () => {
    const { heron } = await makeBothTell()
    const began = await look()
    await ask("bot_stop", { bot: heron })
    await writeDown(ON_PAPER, SOLANA)
    await judge(barAt(1))
    const then = await look()

    const read = await bench()
    expect(await asPerson()).toEqual(read)
    expect(told(read)).toEqual([
      [ON_PAPER.id, SOLANA, "paper", "ready"],
      [WITH_MONEY.id, ETHER, "live", "idle"],
      [WITH_MONEY.id, ETHER, null, "live"],
      [ON_PAPER.id, SOLANA, null, "paper"],
    ])
    expect(read.movesNote).toBeNull()
    const { because } = legOf(read, ON_PAPER, SOLANA)
    expect(read.moves?.[0]).toEqual({
      ...{ at: then, ref: `version:${ON_PAPER.id}`, version: ON_PAPER.id },
      ...{ name: legOf(read, ON_PAPER, SOLANA).name, series: SOLANA },
      ...{ contracts: "Solana", from: "paper", to: "ready" },
      ...{ condition: because.condition, why: because.text },
      numbers: { wealth: expect.closeTo(barAt(1)) as number, needs: barAt(1) },
      ...{ candidate: 1, experiment: null, bots: [], by: "bench-moves" },
    })
    expect(read.moves?.[2]).toMatchObject({ at: began, bots: [heron] })
  })

  it("fit the state and the series that were asked for, in and out of it", async () => {
    const { heron } = await makeBothTell()
    await look()
    await ask("bot_stop", { bot: heron })
    await look()
    const [moved, seen] = [
      [WITH_MONEY.id, ETHER, "live", "idle"],
      [WITH_MONEY.id, ETHER, null, "live"],
    ]
    expect(told(await bench({ state: "live" }))).toEqual([moved, seen])
    expect(told(await bench({ state: "idle" }))).toEqual([moved])
    expect(told(await bench({ series: ETHER, most: 0 }))).toEqual([moved, seen])
    expect(told(await bench({ state: "idle", series: SOLANA }))).toEqual([])
  })

  it("are ten at most", async () => {
    await addBenchMoves(
      world.test.db,
      OWNER,
      Array.from({ length: 12 }, (_, n): BenchMove =>
        benchMove({
          ...{ n: n + 1, at: world.tools.clock.now + n },
          ...(n === 0
            ? { from: null, to: "paper" }
            : n % 2 === 0
              ? { from: "idle", to: "paper" }
              : { from: "paper", to: "idle" }),
        })
      )
    )
    const { moves } = await bench()
    expect(moves).toHaveLength(10)
    expect(moves?.[0]?.at).toBe(
      new Date(world.tools.clock.now + 11).toISOString()
    )
  })
})

describe("since when a leg stands where it does", () => {
  it("is the look that first saw it there", async () => {
    const { heron } = await makeBothTell()
    const began = await look()
    await look()
    const first = { since: { at: began, isFirstSeen: true }, whyNoSince: null }
    expect(legOf(await bench(), WITH_MONEY, ETHER)).toMatchObject(first)

    await ask("bot_stop", { bot: heron })
    // It moved, and nobody has looked since: the old time would be wrong.
    expect(legOf(await bench(), WITH_MONEY, ETHER)).toMatchObject({
      ...{ state: "idle", since: null },
      whyNoSince:
        "The log has no row for this state yet. It is written once an hour.",
    })
    const then = await look()
    const read = await bench()
    expect(legOf(read, WITH_MONEY, ETHER)).toMatchObject({
      since: { at: then, isFirstSeen: false },
    })
    expect(legOf(read, ON_PAPER, SOLANA)).toMatchObject(first)
  })

  it("is not asked of a version that is on no series", async () => {
    await look()
    const none = (await bench()).legs.find(
      ({ version }) => version === ON_NO_BOT.id
    )
    expect(none).toMatchObject({ series: null, since: null, whyNoSince: null })
  })
})

describe("when the log cannot be told", () => {
  const nothing = async (why: string): Promise<void> => {
    const read = await bench()
    expect(await asPerson()).toEqual(read)
    expect(read).toMatchObject({ moves: null, movesNote: why })
    expect(legOf(read, WITH_MONEY, ETHER)).toMatchObject({
      ...{ state: "live", since: null, whyNoSince: why },
    })
  }

  it("says that it begins within the hour, and that it was never begun", async () => {
    await makeBothTell()
    expect(await bench()).toMatchObject({ moves: [], movesNote: null })
    // Over the connection of the app: it is busy for a moment after a refusal, and a statement beside it is lost.
    const rename = (from: string, to: string) =>
      world.test.db.execute(
        sql.raw(`alter table ktrader.${from} rename to ${to}`)
      )
    await rename("bench_moves", "was_bench_moves")
    try {
      await nothing("This database keeps no log of moves yet.")
    } finally {
      await rename("was_bench_moves", "bench_moves")
    }
  })

  it("says that the database did not answer, and the states stand all the same", async () => {
    await makeBothTell()
    await look()
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const { db } = world.test
    vi.spyOn(db, "selectDistinctOn").mockImplementation(() => {
      throw new Error("The database of the test is down.")
    })
    await nothing(
      "The log of moves could not be read. Load the page again in a minute."
    )
  })

  it("tells an agent nothing while the list of the judge cannot be read, and the owner all", async () => {
    await makeBothTell()
    await writeDown(JUDGED, ETHER)
    await look()
    seal.result = null
    expect((await bench()).moves).toHaveLength(3)
    await world.tools.store.write("watch/candidates.json", "not json")
    const agent = await bench()
    expect(agent).toMatchObject({ moves: null, movesNote: MOVES_WAIT_FOR_LIST })
    expect(legOf(agent, WITH_MONEY, ETHER)).toMatchObject({
      ...{ since: null, whyNoSince: MOVES_WAIT_FOR_LIST },
    })
    const owner = await asPerson()
    expect(owner.moves).toHaveLength(3)
    expect(legOf(owner, WITH_MONEY, ETHER).since).not.toBeNull()
  })
})
