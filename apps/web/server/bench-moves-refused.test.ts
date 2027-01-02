/**
 * A run of the bench-moves job whose rows the database refuses, started as the scheduler does it.
 * Two worlds: in one the judge said yes to a candidate on sealed markets since the last run, in the
 * other it did not. Whatever an agent can ask for after the run has to be the same in both,
 * letter for letter. Every bot and number is made up.
 */
import { listBenchMoves, NO_BENCH_LOG } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { sql } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { cronJob } from "../app/api/cron/cron"
import { createHealth } from "../app/api/jobs/health/health"
import { runBenchMoves } from "./bench-moves-job"
import { startJob } from "./capabilities/job"
import {
  barAt,
  benchWorld,
  BITCOIN,
  botsOfOwner,
  ETHER,
  JUDGED,
  runOf,
  WITH_MONEY,
} from "./testing/bench"
import { OWNER } from "./testing/tools"

vi.mock("@ktrader/live/jobs/seal-lifted", () => ({ JANUARY_TEST_RESULT: null }))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))

const HOUR = 3_600_000
const SECRET = "a-made-up-secret-for-the-scheduler"
const { world, ask, says, makeBot, writeDown, judge } = benchWorld()

const lines: string[] = []
beforeEach(() => {
  // PGlite needs its timers.
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.stubEnv("CRON_SECRET", SECRET)
  lines.length = 0
  for (const part of ["log", "error", "warn", "info"] as const)
    vi.spyOn(console, part).mockImplementation((line: unknown) => {
      lines.push(String(line))
    })
})
afterEach(async () => {
  await takeRows()
  connect(undefined)
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const connect = (store: DocumentStore | undefined): void => {
  ;(globalThis as { ktraderDocuments?: DocumentStore }).ktraderDocuments = store
}

const takeRows = (): Promise<unknown> =>
  world.test.db.execute(
    sql.raw("drop trigger if exists refuse on ktrader.bench_moves")
  )
/** @param when Of which new rows, as SQL. */
async function refuse(when = "true"): Promise<void> {
  const { db } = world.test
  await db.execute(
    sql.raw(
      "create or replace function ktrader.made_up_refusal() returns trigger language plpgsql as $$ begin raise exception 'The row % is refused.', new; end $$"
    )
  )
  await db.execute(
    sql.raw(
      `create trigger refuse before insert on ktrader.bench_moves for each row when (${when}) execute function ktrader.made_up_refusal()`
    )
  )
}

/** The address of the job, as `app/api/cron/bench-moves/route.ts` has it, on the storage of the test. */
const handler = cronJob("bench-moves", 300, (tools) =>
  runBenchMoves({
    ...tools,
    openDb: world.tools.openDb,
    bots: () => botsOfOwner(world.tools),
  })
)
const call = (): Promise<Response> =>
  handler(
    new Request("https://ktrader.test/api/cron/bench-moves", {
      headers: { authorization: `Bearer ${SECRET}` },
    })
  )

const log = async () => {
  const rows = await listBenchMoves(world.test.db, OWNER, {
    ...{ state: null, series: null, kept: [], most: 100 },
  })
  if (rows === NO_BENCH_LOG) throw new Error(rows)
  return rows.map(({ series, from, to }) => [series, from, to])
}

const LEFT = [
  [ETHER, null, "live"],
  [BITCOIN, null, "candidate"],
]

/** One world from its beginning to the run that is refused, and all that an agent can learn after it. */
async function told(
  wealth: number,
  refused: string | undefined
): Promise<{ agent: string[]; status: number; log: unknown[] }> {
  connect(world.tools.store)
  const later = (): void => {
    world.tools.clock.now += HOUR
    vi.setSystemTime(world.tools.clock.now)
  }
  const heron = await makeBot("Heron", WITH_MONEY, ETHER, {
    ...{ money: "real", series: ETHER, sharePercent: 40 },
  })
  await says({ id: heron, side: "real" }, runOf(WITH_MONEY, ETHER, 0.35))
  await writeDown(JUDGED, BITCOIN)
  await judge(1)
  later()
  expect((await call()).status).toBe(200)
  expect(await log()).toEqual(LEFT)

  // A leg on open markets moves in both worlds.
  await ask("bot_stop", { bot: heron })
  await judge(wealth)
  await refuse(refused)
  later()
  lines.length = 0
  const answer = await call()
  const agent = [answer.status.toString(), await answer.text(), ...lines]
  world.tools.checks.jobs = createHealth({
    store: () => world.tools.store,
    viewer: () => Promise.resolve(OWNER),
    env: { DATABASE_URL: "made up" },
    now: world.tools.now,
  })
  world.tools.startJob = (job) =>
    startJob(job, { CRON_SECRET: SECRET }, () => call())
  for (const [name, input] of [
    ["system_health", {}],
    ["bench_read", { most: 500 }],
    ["bench_read", { most: 0, state: "ready" }],
    ["job_run", { job: "bench-moves" }],
    ["system_health", {}],
  ] as const)
    agent.push(
      await ask(name, input).then(JSON.stringify, (error: unknown) =>
        String(error)
      )
    )
  return { agent, status: answer.status, log: await log() }
}

describe("tells an agent nothing of what moved", () => {
  /** The same as `beforeEach` of `benchWorld`, for the second world of a test. */
  const both = async (refused?: string) => {
    const moved = await told(barAt(1), refused)
    await takeRows()
    await world.startAgain()
    const still = await told(1, refused)
    expect(moved.agent).toEqual(still.agent)
    expect(moved.agent.join("\n")).not.toMatch(/Failed query|params|is refused/)
    return { moved, still }
  }

  it("when the database takes no row", async () => {
    const { moved } = await both()
    expect(moved.status).toBe(500)
    expect(moved.log).toEqual(LEFT)
    expect(moved.agent.join("\n")).toContain(
      "The database did not take the log of moves of the bench."
    )
  })

  it("when it refuses one row for what is in it, and writes the others", async () => {
    const { moved, still } = await both("new.to_state = 'ready'")
    expect(moved.status).toBe(200)
    const open = [ETHER, "live", "idle"]
    expect(moved.log).toEqual([open, ...LEFT])
    expect(still.log).toEqual(moved.log)
  })
})
