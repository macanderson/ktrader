/**
 * The address of the bench-moves job, called as the scheduler does it, and what an agent and the
 * owner learn of a run afterwards. The seal is on. In this order:
 *
 * 1. whose eyes it looks with
 * 2. rows that the database refuses, in two worlds: in one the judge said yes to a candidate on
 *    sealed markets since the last run, in the other it did not. Whatever an agent can ask for
 *    after the run has to be the same in both, letter for letter.
 * 3. a part of the bench that stays unread, and the alarm for it
 *
 * What the job writes: `server/bench-moves-job.test.ts`. Every bot and number is made up.
 */
import { listBenchMoves, NO_BENCH_LOG } from "@ktrader/db"
import type * as DbModule from "@ktrader/db"
import type { Db, DocumentStore } from "@ktrader/db"
import { sql } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { StrategyBench } from "../../../../server/capabilities/bench"
import { startJob } from "../../../../server/capabilities/job"
import {
  barAt,
  benchWorld,
  BITCOIN,
  ETHER,
  JUDGED,
  runOf,
  WITH_MONEY,
} from "../../../../server/testing/bench"
import { OWNER } from "../../../../server/testing/tools"
import { createHealth } from "../../jobs/health/health"
import { GET } from "./route"

const opened = vi.hoisted(() => ({
  db: (): Promise<unknown> => Promise.resolve(null),
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof DbModule>()),
  getDb: () => opened.db() as Promise<Db | null>,
}))
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({ JANUARY_TEST_RESULT: null }))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))

const HOUR = 3_600_000
const SECRET = "a-made-up-secret-for-the-scheduler"
const { world, ask, asPerson, says, makeBot, writeDown, judge, fileOf } =
  benchWorld()

const lines: string[] = []
beforeEach(() => {
  // PGlite needs its timers.
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.stubEnv("CRON_SECRET", SECRET)
  opened.db = () => world.tools.openDb()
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

const call = (): Promise<Response> =>
  GET(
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

const later = (hours = 1): void => {
  world.tools.clock.now += hours * HOUR
  vi.setSystemTime(world.tools.clock.now)
}

/** A bot with real money that trades, and a candidate on sealed markets that the judge has. One run has seen both. */
async function began(): Promise<{ heron: string }> {
  connect(world.tools.store)
  const heron = await makeBot("Heron", WITH_MONEY, ETHER, {
    ...{ money: "real", series: ETHER, sharePercent: 40 },
  })
  await says({ id: heron, side: "real" }, runOf(WITH_MONEY, ETHER, 0.35))
  await writeDown(JUDGED, BITCOIN)
  await judge(1)
  later()
  expect((await call()).status).toBe(200)
  expect(await log()).toEqual(LEFT)
  world.tools.checks.jobs = createHealth({
    store: () => world.tools.store,
    viewer: () => Promise.resolve(OWNER),
    env: { DATABASE_URL: "made up" },
    now: world.tools.now,
  })
  return { heron }
}

/** One world from its beginning to the run that is refused, and all that an agent can learn after it. */
async function told(
  wealth: number,
  refused: string | undefined
): Promise<{ agent: string[]; status: number; log: unknown[] }> {
  const { heron } = await began()
  // A leg on open markets moves in both worlds.
  await ask("bot_stop", { bot: heron })
  await judge(wealth)
  await refuse(refused)
  later()
  lines.length = 0
  const answer = await call()
  const agent = [answer.status.toString(), await answer.text(), ...lines]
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

it("looks as the owner's own job, so the log has what no agent may hear", async () => {
  await began()
  await judge(barAt(1))
  later()
  expect((await call()).status).toBe(200)
  expect(await log()).toEqual([[BITCOIN, "candidate", "ready"], ...LEFT])
  expect((await asPerson()).moves?.[0]?.to).toBe("ready")
  const { moves } = (await ask("bench_read", { most: 500 })) as StrategyBench
  expect(moves?.map(({ series, to }) => [series, to])).toEqual([
    [ETHER, "live"],
  ])
})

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

describe("speaks up when a part of the bench stays unread for a day", () => {
  const problems = async (): Promise<string[]> => {
    const { jobs } = (await ask("system_health", {})) as {
      jobs: { problems: string[] }
    }
    return jobs.problems.filter((one) => one.includes("bench-moves"))
  }
  /** Runs for a day and an hour. All of them count as good. */
  const aDay = async (): Promise<void> => {
    for (const hours of [1, 12, 13]) {
      expect(await problems()).toEqual([])
      later(hours)
      expect((await call()).status).toBe(200)
    }
  }

  it("for a bot with real money whose commands are damaged", async () => {
    const { heron } = await began()
    const bot = { id: heron, side: "real" } as const
    await world.tools.store.write(fileOf(bot, "control.json"), "not json")
    await aDay()
    expect(await problems()).toEqual([
      expect.stringMatching(
        /^The bench-moves job could not read all of the bots with real money since .* UTC, so what it writes down has gaps\.$/
      ),
    ])
  })

  it("for a rule of the judge that this version cannot read, and not for which", async () => {
    await began()
    const name = "watch/candidates.json"
    const saved = await world.tools.store.read(name)
    const list = JSON.parse(new TextDecoder().decode(saved?.body)) as {
      entries: { body: object }[]
    }
    for (const entry of list.entries) entry.body = { schema: 9_999 }
    await world.tools.store.write(name, JSON.stringify(list))
    await aDay()
    const [problem, ...others] = await problems()
    expect(others).toEqual([])
    expect(problem).toMatch(
      /^The bench-moves job could not read all of the candidates and their tests since .* UTC, so what it writes down has gaps\.$/
    )
  })
})
