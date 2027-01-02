import { askModel } from "@ktrader/agent/ask"
import type { CodingServer } from "@ktrader/agent/sessions"
import { connectStella } from "@ktrader/agent/stella"
import { fakeEngine, type FakeEngine } from "@ktrader/agent/testing/engine"
import {
  type AskedOfOpenAi,
  fakeOpenAi,
  type Said,
} from "@ktrader/agent/testing/openai"
import { AT_OPENROUTER } from "@ktrader/agent/testing/provider"
import { MOST_STEPS } from "@ktrader/agent/turn"
import { isCapabilityName } from "@ktrader/capabilities/registry"
import { readBotControl, writeBotStatus } from "@ktrader/db"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import type { Asker } from "../capabilities/invoke"
import { readApprovals } from "../capabilities/store"
import {
  botStatus,
  NOW,
  OWNER,
  type TestTools,
  testTools,
} from "../testing/tools"
import { withWhy } from "../testing/invoke"

import { INSTRUCTIONS, isReport, RESEARCH } from "./instructions"
import type { ShepherdWake } from "./store"
import { type Limits, ROUNDS, think, thinkWith, wakingMessage } from "./turn"

const MINUTE = 60_000
const REAL = { ...OWNER, side: "real" } as const
const PAPER = { ...OWNER, side: "paper" } as const

const WAKE: ShepherdWake = {
  id: "wake-1",
  startedTs: NOW,
  endedTs: null,
  why: {
    day: "2026-12-28",
    alarms: [
      {
        id: "a",
        ts: NOW - MINUTE,
        title: "an edge may have faded",
        text: "It.",
      },
    ],
  },
  tries: 1,
  brief: [
    { capability: "watch_read", input: { days: 7 }, ok: true, text: "{signs}" },
    { capability: "system_health", input: {}, ok: false, text: "No answer." },
  ],
  asked: [],
  report: null,
  problem: null,
  costUsd: null,
  countedUsd: null,
  models: [],
}
/** When the report is due in these tests. */
const DUE = NOW + 10 * MINUTE

let engine: FakeEngine
let clock: StepClock
let tools: TestTools
let asker: Asker
beforeAll(async () => {
  engine = await fakeEngine()
})
afterAll(() => engine.close())
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  clock = new StepClock(NOW)
  tools = { ...testTools(), now: clock.now }
  await writeBotStatus(tools.store, REAL, botStatus("live"))
  await writeBotStatus(tools.store, PAPER, botStatus("paper"))
  asker = { viewer: OWNER, tools, via: "shepherd", conversation: WAKE.id }
})

type Answering = (asked: AskedOfOpenAi) => Said
/** Lets a model think about `WAKE`: one answer after the other, or each by what it was asked. */
async function thought(
  answers: (Said | Answering)[] | Answering,
  limits: Partial<Limits> = {}
) {
  const router = fakeOpenAi((asked, count) => {
    const answer =
      typeof answers === "function"
        ? answers
        : (answers[count - 1] ?? { status: 503 })
    return typeof answer === "function" ? answer(asked) : answer
  })
  const provider = AT_OPENROUTER
  const made = await thinkWith({
    stella: connectStella(engine),
    askers: [
      {
        provider,
        ask: askModel({ provider, key: "a-made-up-key", fetch: router.fetch }),
      },
    ],
  })(WAKE, asker, {
    limitUsd: 2,
    clock: { ...clock.timers, now: clock.now },
    reportFromTs: DUE,
    signal: new AbortController().signal,
    ...limits,
  })
  return { ...made, router }
}
const START_PAPER: Said = {
  calls: [
    {
      name: "bot_start",
      input: withWhy("bot_start", { bot: "paper", minutes: null }),
    },
  ],
}

it("has no tool for the open web or for GitHub issues, and cannot use one that it names", async () => {
  const { router } = await thought([
    { calls: [{ name: "web_search", input: { search: "bitcoin news" } }] },
    { text: "Research: none." },
  ])
  const tools = JSON.stringify(router.asked[0]?.tools)
  expect(tools).toContain('"arxiv_search"')
  expect(tools).not.toMatch(/"name":"(web_(search|read)|issues?_\w+)"/)
  expect(JSON.stringify(router.asked[1]?.messages)).toContain(
    "There is no tool named web_search."
  )
})

const LOOK: Said = { calls: [{ name: "watch_read", input: {} }] }
/** A model that always wants to see more, and writes its report only when a tool says that it is due. */
const curious =
  (cost: number | null): Answering =>
  ({ messages }) =>
    JSON.stringify(messages.at(-1)).includes("Write your report now.")
      ? { text: "Money: enough seen.", cost }
      : { ...LOOK, cost }

describe("what it is told about its job", () => {
  it("names only tools that it has", () => {
    const named =
      `${INSTRUCTIONS}\n${RESEARCH}`.match(/\b[a-z]+_[a-z_]+\b/g) ?? []
    expect(named).toContain("backtest_run")
    expect(named).toContain("coding_start")
    expect(named).toContain("experiment_register")
    expect(named.filter((name) => !isCapabilityName(name))).toEqual([])
  })

  // The code holds them back (`@ktrader/live/jobs/seal`). Named here so that no call is spent on them.
  it("keeps the days of the January test shut", () => {
    expect(INSTRUCTIONS).toContain("at 2026-12-05 or before")
    expect(INSTRUCTIONS).toContain("Leave backtest_look alone")
  })

  it("knows a report by the names of its parts, however they are written", () => {
    for (const text of [
      "Money: 12 dollars.",
      "Here it is.\n\n**Changes:** none.",
      "## To build\nA source of prices.",
      "Seen 3 alarms.",
      "\u2022 You \u2013 connect the store.",
    ])
      expect(isReport(text), text).toBe(true)
    for (const text of [
      "",
      "I will look at the money of each bot first.",
      "You are out of time.",
      "Money is what I look at first.",
    ])
      expect(isReport(text), text).toBe(false)
  })
})

describe("the message that wakes it", () => {
  it("says why, what time it is, how long it has and what the brief found", () => {
    const text = wakingMessage(
      WAKE,
      { limitUsd: 2, reportFromTs: NOW + 10 * MINUTE },
      NOW + 30_000
    )
    expect(text).toContain(
      "You wake for the day and for an alarm of the watch."
    )
    expect(text).toContain("Monday, December 28, 2026 at 2:22 PM in New York")
    expect(text).toContain(`about 9 minutes, $2 and ${ROUNDS} rounds of calls`)
    expect(text).toContain("an edge may have faded. It.")
    expect(text).toContain('## watch_read {"days":7}\n{signs}')
    expect(text).toContain(
      "## system_health {}\nIt could not be read. No answer."
    )
    expect(text).not.toContain("try")
  })

  it("asks for one question in a wake for research, and in no other", () => {
    const limits = { limitUsd: 2, reportFromTs: NOW + 10 * MINUTE }
    const why = { day: null, alarms: [], research: "2026-12-28T16:30" }
    const text = wakingMessage({ ...WAKE, why }, limits, NOW)
    expect(text).toContain("You wake for research.")
    expect(text).toContain(RESEARCH)
    expect(text.indexOf(RESEARCH)).toBeLessThan(text.indexOf("The brief"))
    expect(wakingMessage(WAKE, limits, NOW)).not.toContain(RESEARCH)
  })

  it("tells a later try what became of the first one", () => {
    const text = wakingMessage(
      { ...WAKE, tries: 2, why: { day: null, alarms: WAKE.why.alarms } },
      { limitUsd: 2, reportFromTs: NOW },
      NOW
    )
    expect(text).toContain("You wake for an alarm of the watch.")
    expect(text).toContain("This is try 2")
  })
})

describe("what a model makes of a wake", () => {
  it("is its last answer, after what it asked for and changed", async () => {
    const made = await thought([
      { calls: [{ name: "bot_status", input: { bot: "paper" } }], cost: 0.25 },
      { ...START_PAPER, cost: 0.25 },
      { text: "Money: nothing yet.", cost: 0.25 },
    ])
    expect(made).toMatchObject({
      report: "Money: nothing yet.",
      problem: null,
      asked: [
        { capability: "bot_status", input: { bot: "paper" }, ok: true },
        { capability: "bot_start", ok: true },
      ],
      costUsd: 0.75,
      models: [AT_OPENROUTER.model],
    })
    expect((await readBotControl(tools.store, PAPER)).control.enabled).toBe(
      true
    )
    // Each change is an act of its own, and says who made it and in which wake.
    expect(await readApprovals(tools.store, OWNER)).toMatchObject([
      {
        capability: "bot_start",
        via: "shepherd",
        conversation: WAKE.id,
        state: "done",
      },
    ])
    const [first] = made.router.asked[0]?.messages ?? []
    expect(first).toMatchObject({ role: "system" })
    expect(JSON.stringify(first)).toContain(INSTRUCTIONS.slice(0, 60))
  })

  it("gives the bot with real money any strategy, one outside our setups too", async () => {
    const made = await thought([
      {
        calls: [
          {
            name: "bot_assign_strategy",
            input: withWhy("bot_assign_strategy", {
              bot: "real",
              strategy: "version:learned-odds@1",
            }),
          },
        ],
      },
      { text: "Changes: the bot with real money has another strategy." },
    ])
    expect(made.asked).toMatchObject([
      { capability: "bot_assign_strategy", ok: true },
    ])
    expect(await readApprovals(tools.store, OWNER)).toMatchObject([
      { capability: "bot_assign_strategy", via: "shepherd", state: "done" },
    ])
  })

  it("has code written by a coding session, as an act of the shepherd", async () => {
    const start = vi.fn<CodingServer["start"]>(({ title }) =>
      Promise.resolve({
        id: "abcd1234",
        title,
        repository: "macanderson/ktrader",
        branch: "stella/add-a-source-abcd1234",
        state: "queued",
        problem: null,
        model: "anthropic/claude-opus-5-6",
        effort: null,
        parent: null,
        createdTs: NOW,
        updatedTs: NOW,
        turns: 0,
        costUsd: 0,
        isCostReported: true,
        pull: null,
      })
    )
    tools.coding = { start } as Partial<CodingServer> as CodingServer
    const made = await thought([
      {
        calls: [
          {
            name: "coding_start",
            input: {
              title: "Add a source",
              task: "Silver has no source of prices.",
              model: "anthropic/claude-opus-5-6",
            },
          },
        ],
      },
      { text: "To build: a session adds a source for silver." },
    ])
    expect(made.asked).toMatchObject([{ capability: "coding_start", ok: true }])
    expect(start).toHaveBeenCalledOnce()
    expect(await readApprovals(tools.store, OWNER)).toMatchObject([
      { capability: "coding_start", via: "shepherd", state: "done" },
    ])
  })

  it("is written while there is time: from then on no tool runs", async () => {
    const made = await thought([
      () => {
        clock.runUntil(DUE)
        return START_PAPER
      },
      { text: "Money: I had no time to look." },
    ])
    expect(made.report).toBe("Money: I had no time to look.")
    expect(made.asked).toEqual([])
    expect((await readBotControl(tools.store, PAPER)).control.enabled).toBe(
      false
    )
    expect(JSON.stringify(made.router.asked[1]?.messages)).toContain(
      "The time of this wake is nearly used up"
    )
  })

  it("does not wait for a tool that is still at work when the report is due", async () => {
    tools.checks.jobs = () => {
      clock.runUntil(DUE)
      return new Promise(() => undefined)
    }
    const made = await thought([
      { calls: [{ name: "system_health", input: {} }] },
      { text: "Seen: the checks were too slow." },
    ])
    expect(made).toMatchObject({
      report: "Seen: the checks were too slow.",
      problem: null,
      asked: [{ capability: "system_health", ok: false }],
    })
    expect(JSON.stringify(made.router.asked[1]?.messages)).toContain(
      "this is still at work"
    )
  })

  it("does not begin a change once the report is due", async () => {
    const { listedBot } = tools
    tools.listedBot = (id) => {
      clock.runUntil(DUE)
      return listedBot(id)
    }
    const made = await thought([
      START_PAPER,
      { text: "Changes: none, there was no time." },
    ])
    expect(made.report).not.toBeNull()
    expect(await readApprovals(tools.store, OWNER)).toEqual([])
    expect((await readBotControl(tools.store, PAPER)).control.enabled).toBe(
      false
    )
  })

  it.each([
    // The last quarter of the limit is for the report.
    { cost: 0.1, looks: 7 },
    // Two answers like the dearest one are, when they cost more.
    { cost: 0.15, looks: 4 },
    { cost: 0.3, looks: 1 },
    // One answer took more than half. The report is worth the rest and a little more.
    { cost: 0.6, looks: 0 },
  ])(
    "is written while there is money, with answers of $cost of a dollar",
    async ({ cost, looks }) => {
      const made = await thought(curious(cost), { limitUsd: 1 })
      expect(made).toMatchObject({
        report: "Money: enough seen.",
        problem: null,
      })
      expect(made.asked).toHaveLength(looks)
      expect(made.costUsd).toBeCloseTo((looks + 2) * cost)
    }
  )

  it("is written while there is money, also when nobody says what an answer costs", async () => {
    const made = await thought(curious(null), { limitUsd: 0.02 })
    expect(made).toMatchObject({
      report: "Money: enough seen.",
      problem: null,
      costUsd: null,
    })
    expect(made.countedUsd).toBeGreaterThan(0)
    expect(made.countedUsd).toBeLessThanOrEqual(0.02)
    expect(made.asked.length).toBeLessThan(ROUNDS)
  })

  it("is kept when it breaks off in the middle, and says so", async () => {
    const made = await thought([
      { text: "Money: 12 dollars. Changes: I", finish: "length" },
    ])
    expect(made).toMatchObject({
      report: "Money: 12 dollars. Changes: I",
      problem: {
        text: expect.stringContaining("breaks off") as string,
        again: false,
      },
    })
  })

  it("is written before the turn runs out of answers", async () => {
    const made = await thought(curious(0))
    expect(made).toMatchObject({
      report: "Money: enough seen.",
      problem: null,
    })
    expect(made.asked).toHaveLength(ROUNDS)
    expect(made.router.asked.length).toBeLessThan(MOST_STEPS)
  })
})

describe("a wake without a report", () => {
  const NONE = { report: null, asked: expect.any(Array) as unknown[] }

  it("is not tried again once it has spent its limit, as by a model that goes on looking", async () => {
    const dear = { ...LOOK, cost: 0.6 }
    const made = await thought([dear, dear, { text: "Never asked for." }], {
      limitUsd: 1,
    })
    expect(made).toMatchObject({ ...NONE, costUsd: 1.2 })
    expect(made.problem?.again).toBe(false)
    expect(made.problem?.text).toContain("SHEPHERD_WAKE_LIMIT_USD")
  })

  it("is tried again when no model answers or it says nothing, and keeps what it cost", async () => {
    const down = await thought([{ ...LOOK, cost: 0.1 }])
    expect(down).toMatchObject({ ...NONE, costUsd: 0.1 })
    expect(down.problem).toMatchObject({ again: true })
    expect(down.asked).toHaveLength(1)
    const silent = await thought([{ text: " " }])
    expect(silent).toMatchObject({ ...NONE, problem: { again: true } })
  })

  it("is tried again when its last words are no report, and tells them", async () => {
    const words = "I will look at the money of each bot first."
    expect(await thought([{ text: words }])).toMatchObject({
      ...NONE,
      problem: { text: expect.stringContaining(words) as string, again: true },
    })
  })

  it("counts an answer that could not be used, and says nothing of the cost when the provider does not", async () => {
    const broken = await thought([
      { calls: [{ name: "watch_read", input: '{"days":' }], cost: 0.1 },
      { ...LOOK, cost: 0.1 },
    ])
    expect(broken.costUsd).toBeCloseTo(0.2)
    const untold = await thought([
      { ...LOOK, cost: 0.1 },
      { text: "Money: nothing yet.", cost: null },
    ])
    expect(untold).toMatchObject({
      report: "Money: nothing yet.",
      costUsd: null,
    })
  })

  it("is tried again when the time is over", async () => {
    const gone = new AbortController()
    const made = await thought(
      [
        () => {
          gone.abort()
          return { text: "Too late." }
        },
      ],
      { signal: gone.signal }
    )
    expect(made).toMatchObject({
      ...NONE,
      problem: { text: expect.stringContaining("ran out of time") as string },
    })
  })

  it("ends in time while a tool still works", async () => {
    const gone = new AbortController()
    tools.checks.jobs = () => {
      gone.abort()
      return new Promise(() => undefined)
    }
    const made = await thought(
      [{ calls: [{ name: "system_health", input: {} }], cost: 0.1 }],
      { signal: gone.signal }
    )
    expect(made).toMatchObject({
      problem: { text: expect.stringContaining("ran out of time") as string },
      asked: [{ capability: "system_health", ok: false }],
      costUsd: 0.1,
    })
  })

  it("says what is missing while the agent of the app has no engine, no key or no storage", async () => {
    const wake = () =>
      think(WAKE, asker, {
        limitUsd: 2,
        clock: { ...clock.timers, now: clock.now },
        reportFromTs: DUE,
        signal: new AbortController().signal,
      })
    const without = (text: string) => ({
      ...NONE,
      problem: { text: expect.stringContaining(text) as string, again: true },
    })
    expect(await wake()).toMatchObject(without("STELLA_URL and STELLA_TOKEN"))
    tools.env = {
      STELLA_URL: engine.url,
      STELLA_TOKEN: engine.token,
    }
    expect(await wake()).toMatchObject(without("under Agent"))
    vi.spyOn(tools.store, "read").mockRejectedValue(new Error("Gone."))
    expect(await wake()).toMatchObject(without("storage"))
  })
})
