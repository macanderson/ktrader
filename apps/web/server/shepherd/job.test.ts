import { writeBotStatus } from "@ktrader/db"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { type Clock, systemClock } from "@ktrader/live/clock"
import { gapSignsDocument } from "@ktrader/live/gap-signs"
import { takeLease } from "@ktrader/live/jobs/lease"
import { planOf, signAfter, steady } from "@ktrader/live/testing/gap-days"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { botStatus, OWNER, type TestTools, testTools } from "../testing/tools"

import { runShepherd } from "./job"
import { readShepherdState, readWakes } from "./store"
import { type Think, type Thought } from "./turn"
import { CUT_OFF, NEVER_AWAKE, TRY_AGAIN_MS } from "./wake"

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** Two hours after a day began to wake it. */
const AFTERNOON = Date.UTC(2026, 11, 31, 14)

const GOOD: Thought = {
  report: "Money: 12 dollars.",
  problem: null,
  asked: [{ capability: "bot_history", input: { bot: "real" }, ok: true }],
  costUsd: 0.4,
  countedUsd: 0.4,
  models: ["maker/large"],
}
const DOWN: Thought = {
  ...GOOD,
  report: null,
  problem: { text: "No model could answer.", again: true },
}

const ENV = {
  SHEPHERD_WAKE_LIMIT_USD: "2",
  STELLA_URL: "https://stella.test",
  STELLA_TOKEN: "a-made-up-token",
}

let tools: TestTools
let think: ReturnType<typeof vi.fn<Think>>
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  const made = testTools()
  tools = { ...made, env: ENV }
  tools.clock.now = AFTERNOON
  await writeBotStatus(
    tools.store,
    { ...OWNER, side: "real" },
    botStatus("live")
  )
  think = vi.fn<Think>().mockResolvedValue(GOOD)
})

const LIMIT = 800_000
const runWith = (clock: Clock) =>
  runShepherd(
    { store: tools.store, clock, deadline: clock.now() + LIMIT },
    {
      viewer: () => Promise.resolve(OWNER),
      tools: () => tools,
      think,
    }
  )
const run = (now = tools.clock.now) => {
  tools.clock.now = now
  return runWith({ ...systemClock, now: tools.now })
}
/** A run from `AFTERNOON` on whose clock goes on by itself, a second at a time, until it has answered. */
async function runThrough() {
  const clock = new StepClock(AFTERNOON)
  tools = { ...tools, now: clock.now }
  let hasAnswered = false
  const job = runWith({ ...clock.timers, now: clock.now })
  const answered = (): void => {
    hasAnswered = true
  }
  job.then(answered, answered)
  while (!hasAnswered) {
    await new Promise(setImmediate)
    clock.runUntil(clock.now() + 1_000)
  }
  return job
}
/** Lets the store refuse the end of a wake `times` times. */
function refuseTheEnd(times: number) {
  const write = tools.store.write.bind(tools.store)
  let refused = 0
  vi.spyOn(tools.store, "write").mockImplementation((name, body) => {
    const isEnd = /"endedTs":\d/.test(new TextDecoder().decode(body as never))
    if (!isEnd || refused === times) return write(name, body)
    refused++
    return Promise.reject(new Error("The store is down."))
  })
}
const wakes = async () =>
  (await readWakes(tools.store, OWNER, { before: null, most: 20 })).wakes.map(
    ({ wake }) => wake
  )
const ring = (day: number) =>
  gapSignsDocument.save(tools.store, {
    signs: {
      "eth-15m": {
        ...signAfter(planOf("eth-15m"), steady(3)),
        alarms: [Math.floor(day / DAY)],
      },
    },
  })

describe("a day", () => {
  it("wakes it once, and keeps what it knew, what it did and its report", async () => {
    const first = await run()
    expect(first).toMatchObject({
      job: "shepherd",
      did: { wake: { day: "2026-12-31", alarms: [], tries: 1, costUsd: 0.4 } },
      left: null,
    })
    expect(first.failed).toBeUndefined()
    const [wake] = await wakes()
    expect(wake).toMatchObject({
      id: first.did.wake?.id,
      startedTs: AFTERNOON,
      endedTs: AFTERNOON,
      why: { day: "2026-12-31", alarms: [] },
      ...GOOD,
    })
    expect(wake?.brief.map(({ capability, ok }) => [capability, ok])).toEqual([
      ["accounts_read", true],
      ["bots_list", true],
      ["bot_status", true],
      ["bot_status", true],
      ["strategies_list", true],
      ["watch_read", true],
      ["candidates_list", true],
      ["search_read", true],
      ["system_health", true],
      ["approvals_list", true],
      // These tests have no server for coding sessions.
      ["coding_list", false],
      ["shepherd_read", true],
    ])

    const second = await run(AFTERNOON + HOUR)
    expect(second.did.wake).toBeNull()
    expect(second.failed).toBeUndefined()
    await run(AFTERNOON + DAY)
    expect(think).toHaveBeenCalledTimes(2)
    expect(await wakes()).toHaveLength(2)
  })

  it("is over although the store refused its end at first", async () => {
    refuseTheEnd(3)
    expect((await runThrough()).failed).toBeUndefined()
    expect(await wakes()).toMatchObject([GOOD])
    expect((await run(AFTERNOON + 2 * HOUR)).did.wake).toBeNull()
    expect(think).toHaveBeenCalledTimes(1)
  })

  it("gives the model the brief, the limit and its time, and asks as the shepherd", async () => {
    await run()
    const [wake, asker, limits] = think.mock.calls[0] ?? []
    expect(wake?.brief.length).toBeGreaterThan(0)
    expect(asker).toMatchObject({ via: "shepherd", conversation: wake?.id })
    expect(limits?.limitUsd).toBe(2)
    // Time for two long answers before the last write, and for that one before the function ends.
    expect(limits?.reportFromTs).toBe(AFTERNOON + 530_000)
  })

  it("stops the model while there is time for the last write", async () => {
    think.mockImplementation(
      (_wake, _asker, { signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve(DOWN))
        })
    )
    expect((await runThrough()).failed).toBe(DOWN.problem?.text)
    const [wake] = await wakes()
    expect(wake?.endedTs).toBe(AFTERNOON + LIMIT - 30_000)
  })
})

describe("an alarm of the watch", () => {
  it("wakes it once more, whatever the day did", async () => {
    await run()
    await ring(AFTERNOON - DAY)
    const report = await run(AFTERNOON + HOUR)
    expect(report.did.wake).toMatchObject({
      day: null,
      alarms: [expect.stringMatching(/^faded-gap-eth-15m-\d+$/)],
    })
    expect((await run(AFTERNOON + 2 * HOUR)).did.wake).toBeNull()
    expect(think).toHaveBeenCalledTimes(2)
  })
})

describe("a wake that comes to no report", () => {
  it("keeps the brief, fails the job until one ends well, and is tried again after an hour", async () => {
    think.mockResolvedValueOnce(DOWN)
    expect((await run()).failed).toBe(DOWN.problem?.text)
    const [wake] = await wakes()
    expect(wake).toMatchObject({
      report: null,
      problem: DOWN.problem,
      costUsd: 0.4,
    })
    expect(wake?.brief).not.toEqual([])

    const between = await run(AFTERNOON + TRY_AGAIN_MS - 1)
    expect(between.did.wake).toBeNull()
    expect(between.failed).toBe(
      "Nothing wakes the shepherd now. Its last wake did not end well: No model could answer."
    )

    const again = await run(AFTERNOON + TRY_AGAIN_MS)
    expect(again.did.wake?.tries).toBe(2)
    expect(again.failed).toBeUndefined()
    expect((await run(AFTERNOON + 2 * HOUR)).failed).toBeUndefined()
  })

  it("counts as cut off when the run died, and is tried again", async () => {
    think.mockRejectedValueOnce(new Error("the process died"))
    await expect(run()).rejects.toThrow("the process died")
    expect((await wakes())[0]).toMatchObject({ endedTs: null, report: null })
    expect((await run(AFTERNOON + HOUR / 2)).failed).toContain(CUT_OFF)
    expect((await run(AFTERNOON + HOUR)).did.wake?.tries).toBe(2)
  })

  it("counts as cut off when the store is down until the function ends", async () => {
    refuseTheEnd(Infinity)
    await expect(runThrough()).rejects.toThrow("The store is down.")
    vi.restoreAllMocks()
    // No write began so late that the function could end in the middle of it.
    expect(tools.now()).toBeLessThanOrEqual(AFTERNOON + LIMIT - 10_000)
    expect((await wakes())[0]).toMatchObject({ endedTs: null, report: null })
  })
})

it("goes on without a part of the brief that could not be read, and says which", async () => {
  const noBot = () => Promise.reject(new Error("no answer"))
  tools = { ...tools, bot: noBot, listedBot: noBot }
  expect((await run()).failed).toBeUndefined()
  const [wake] = await wakes()
  const missing = wake?.brief.filter(({ ok }) => !ok) ?? []
  expect(missing.map(({ capability }) => capability)).toContain("bot_status")
  expect(missing[0]?.text).toBe("The storage or Kalshi did not answer.")
  expect(wake?.brief.some(({ ok }) => ok)).toBe(true)
  expect(think).toHaveBeenCalledTimes(1)
})

it("does not wait for a slow part of the brief", async () => {
  const slow = () => new Promise<never>(() => undefined)
  tools = { ...tools, bot: slow, listedBot: slow }
  expect((await runThrough()).failed).toBeUndefined()
  const [wake] = await wakes()
  expect(wake?.brief.filter(({ ok }) => !ok)).toMatchObject([
    // Each of these asks a bot for something.
    ...[
      ...["accounts_read", "bots_list", "bot_status", "bot_status"],
      "strategies_list",
    ].map((capability) => ({
      capability,
      text: expect.stringContaining("60 seconds") as string,
    })),
    {
      capability: "coding_list",
      text: expect.stringContaining("no server for coding") as string,
    },
  ])
  expect(wake?.report).toBe(GOOD.report)
})

describe("the shepherd sleeps", () => {
  it("until its limit is set, and says how", async () => {
    tools = { ...tools, env: {} }
    const report = await run()
    expect(report.left).toContain("SHEPHERD_WAKE_LIMIT_USD")
    expect(report.failed).toBeUndefined()
    expect(await readShepherdState(tools.store, OWNER)).toEqual(NEVER_AWAKE)
    expect(think).not.toHaveBeenCalled()
  })

  it("while its limit makes no sense, and fails", async () => {
    tools = { ...tools, env: { SHEPHERD_WAKE_LIMIT_USD: "a lot" } }
    expect((await run()).failed).toContain("SHEPHERD_WAKE_LIMIT_USD")
    expect(think).not.toHaveBeenCalled()
  })

  it("while it cannot reach a model, and wakes for the day once the settings are there", async () => {
    tools = { ...tools, env: { SHEPHERD_WAKE_LIMIT_USD: "2" } }
    for (let hour = 0; hour < 5; hour++)
      expect((await run(AFTERNOON + hour * HOUR)).failed).toContain(
        "Set STELLA_URL and STELLA_TOKEN"
      )
    expect(await wakes()).toEqual([])
    expect(await readShepherdState(tools.store, OWNER)).toEqual(NEVER_AWAKE)

    tools = { ...tools, env: ENV }
    const report = await run(AFTERNOON + 5 * HOUR)
    expect(report.did.wake).toMatchObject({ day: "2026-12-31", tries: 1 })
    expect(report.failed).toBeUndefined()
  })

  it("while another run is awake", async () => {
    await takeLease(tools.store, "shepherd", AFTERNOON, AFTERNOON + HOUR)
    expect(await run()).toMatchObject({
      did: { wake: null },
      left: "Another run is awake.",
    })
    expect(think).not.toHaveBeenCalled()
  })

  it("without file storage, where every run would be the first of the day", async () => {
    tools = { ...tools, store: { ...tools.store, kind: "memory" } }
    expect(await run()).toMatchObject({
      did: { wake: null },
      missing: ["file_storage"],
    })
    expect(think).not.toHaveBeenCalled()
  })
})

it("stores no secret of the deployment, whoever names it", async () => {
  vi.stubEnv("STELLA_TOKEN", "a-made-up-token-for-the-engine")
  think.mockResolvedValue({
    ...GOOD,
    report: "Bearer a-made-up-token-for-the-engine",
  })
  await run()
  expect((await wakes())[0]?.report).toBe("Bearer [hidden]")
  vi.unstubAllEnvs()
})

describe("research", () => {
  it("wakes it again and again around the clock once it is switched on, and is kept as its reason", async () => {
    tools = { ...tools, env: { ...ENV, SHEPHERD_RESEARCH_HOURS: "4" } }
    expect((await run()).did.wake).toMatchObject({
      day: "2026-12-31",
      research: null,
    })
    expect((await run(AFTERNOON + 15 * 60_000)).did.wake).toMatchObject({
      day: null,
      alarms: [],
      research: "2026-12-31T12:30",
    })
    expect((await run(AFTERNOON + 2 * HOUR)).did.wake).toBeNull()
    expect((await run(AFTERNOON + 3 * HOUR)).did.wake).toMatchObject({
      research: "2026-12-31T16:30",
    })
    expect((await wakes()).map((wake) => wake?.why.research)).toEqual([
      "2026-12-31T16:30",
      "2026-12-31T12:30",
      undefined,
    ])
  })
})
