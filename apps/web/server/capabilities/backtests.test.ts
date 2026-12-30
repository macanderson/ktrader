/**
 * `backtest_run` and `backtest_result`: what a run answers, which days it reads, how it goes
 * on as a job, what is refused, and what is left of a run when the storage or the server
 * fails. That its numbers are those of the page: `backtests-worker.test.ts`.
 */
import { BOT_REACTION } from "@ktrader/core"
import { ruleWith } from "@ktrader/core/sim/testing"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase } from "@ktrader/db/testing/database"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { postChecks } from "../../lib/backtest/checks-run"
import { runTicket } from "../../lib/backtest/run"
import { commit, readSetup } from "../../lib/backtest/server/service"
import {
  publishSample,
  SAMPLE_DATASET,
  sampleDays,
} from "../../lib/backtest/testing"
import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { accountOf, runHere } from "./backtests"
import { type Asker, invoke } from "./invoke"

/** As they are, until a test lets one fail or never end. */
vi.mock("../../lib/backtest/run", { spy: true })
vi.mock("../../lib/backtest/checks-run", { spy: true })

const DAY = 24 * 3_600_000
const TODAY = Math.floor(NOW / DAY) * DAY
const day = (daysAgo: number): string =>
  new Date(TODAY - daysAgo * DAY).toISOString().slice(0, 10)
/** One that half the Kelly stake buys, so that there is an account to score. */
const RULE = ruleWith({ entry: { kind: "edge", minEdge: 0, odds: "model" } })
const SCORED = {
  outOf: 100,
  kProfitScore: expect.any(Number) as number,
  kSafetyScore: expect.any(Number) as number,
}

it("replays a rule on the server and says what it made of the money", async () => {
  const tools = testTools()
  const today = Math.floor(NOW / DAY) * DAY
  await publishSample(
    tools.store,
    sampleDays({
      firstDay: today - 40 * DAY,
      days: 40,
      perDay: 24,
      withOdds: true,
    }),
    today
  )
  const asker: Asker = { viewer: OWNER, tools, via: "cli", conversation: null }
  const run = async (input: object) => {
    const answer = await invoke(
      "backtest_run",
      { dataset: SAMPLE_DATASET, rule: RULE, ...input },
      asker
    )
    if (!answer.ok) throw new Error(answer.refusal.error)
    return answer.value
  }
  expect(await run({ checks: true })).toMatchObject({
    kind: "done",
    value: {
      isSaved: true,
      whyFewerDaysWereTested: null,
      account: { startDollars: 100, kScores: SCORED },
      checks: { summary: expect.stringMatching(/checks/) as string },
    },
  })
  expect(
    await run({
      account: {
        startDollars: 250,
        sizing: { kind: "dollars", dollars: 5 },
      },
    })
  ).toMatchObject({
    value: {
      account: {
        startDollars: 250,
        size: expect.stringMatching(/\$5/) as string,
      },
      checks: null,
    },
  })

  const setup = await invoke("backtest_setup", {}, asker)
  expect(setup).toMatchObject({
    value: {
      value: {
        datasets: [
          {
            runsThatCount: 2,
            newestRuns: [
              { end: { account: { startDollars: 250 } } },
              // The pages read the scores from what is saved.
              { end: { account: { startDollars: 100, kScores: SCORED } } },
            ],
          },
        ],
      },
    },
  })
})

it("says that a rule with nightly numbers has no day to be tested on yet", async () => {
  const tools = testTools()
  const today = Math.floor(NOW / DAY) * DAY
  await publishSample(
    tools.store,
    sampleDays({
      firstDay: today - 3 * DAY,
      days: 3,
      perDay: 24,
      withOdds: true,
    }),
    today
  )
  const rule = ruleWith({
    entry: { kind: "edge", minEdge: 0, odds: "model", numbers: "nightly" },
  })
  expect(
    await invoke(
      "backtest_run",
      { dataset: SAMPLE_DATASET, rule },
      { viewer: OWNER, tools, via: "cli", conversation: null }
    )
  ).toMatchObject({
    refusal: {
      error: expect.stringContaining(
        "none of these days has them yet"
      ) as string,
    },
  })
})

/** What `runHere` gets beside the request, as the contract fills it in. */
const ASKED = {
  checks: false,
  asJob: false,
  account: {
    startDollars: 100,
    sizing: { kind: "contracts", contracts: 1 },
    minTradeDollars: 0,
    maxTradeDollars: null,
    mostContracts: null,
    followsEdge: {},
  },
} as const

/**
 * Twelve open days and the eight newest locked, and a way to ask with one line.
 *
 * @param empty The days, counted back from today, that nothing came back for.
 * @param short The days that lack one event.
 */
async function bench(
  empty: readonly number[] = [],
  short: readonly number[] = []
) {
  const tools = testTools()
  const days = sampleDays({
    firstDay: TODAY - 20 * DAY,
    days: 20,
    perDay: 24,
    withOdds: true,
  }).map((markets, at) => ({ markets, daysAgo: 20 - at }))
  const full = days.filter(({ daysAgo }) => !empty.includes(daysAgo))
  await publishSample(
    tools.store,
    full.map(({ markets }) => markets),
    TODAY - 8 * DAY,
    SAMPLE_DATASET,
    Object.fromEntries(
      full.map(({ daysAgo }, at) => [at, short.includes(daysAgo) ? 1 : 0])
    ),
    empty.map((daysAgo) => ({
      from: TODAY - daysAgo * DAY,
      to: TODAY - (daysAgo - 1) * DAY,
      missingEvents: 24,
    }))
  )
  const asker: Asker = { viewer: OWNER, tools, via: "cli", conversation: null }
  const ask = async (name: string, input: object) => {
    const answer = await invoke(name, input, asker)
    if (!answer.ok) return { refused: answer.refusal.reason, ...answer.refusal }
    const { value } = answer.value as { value: Record<string, unknown> }
    return value
  }
  return {
    tools,
    asker,
    run: (input: object = {}) =>
      ask("backtest_run", { dataset: SAMPLE_DATASET, rule: RULE, ...input }),
    result: (run: unknown) => ask("backtest_result", { run }),
    tries: async () =>
      (await readSetup(tools.backtest)).datasets[0]?.tries ?? null,
  }
}

/** The names of the documents that were read since, with those of the locked days. */
async function watchReads({ store, backtest }: TestTools) {
  const [dataset] = (await readSetup(backtest)).datasets
  const locked = (dataset?.days ?? []).filter((one) => one.locked)
  expect(locked).toHaveLength(8)
  const read = vi.spyOn(store, "read")
  return {
    days: () =>
      read.mock.calls.filter(([name]) => name.startsWith("datasets/shards/"))
        .length,
    lockedDays: () =>
      read.mock.calls.filter(([name]) =>
        locked.some((one) => name.includes(one.name))
      ).length,
  }
}

describe("the days of a run", () => {
  it("are the newest open ones, or those that were asked for, and the answer names them", async () => {
    const { run } = await bench()
    const asked: [input: object, first: number, last: number, days: number][] =
      [
        [{}, 20, 9, 12],
        [{ lastDays: 3 }, 11, 9, 3],
        [{ firstDay: day(12) }, 12, 9, 4],
        [{ firstDay: day(18), lastDay: day(15) }, 18, 15, 4],
        [{ lastDay: day(15), lastDays: 2 }, 16, 15, 2],
        [{ firstDay: "2020-01-01", lastDay: day(19) }, 20, 19, 2],
      ]
    for (const [input, first, last, days] of asked)
      expect(await run(input), JSON.stringify(input)).toMatchObject({
        firstDay: day(first),
        lastDay: day(last),
        days,
        daysWithoutData: [],
        openDaysToLearnFrom: 0,
      })
  })

  it("have those named that had no data, and no other day", async () => {
    // One before the period, one in it and one that is locked. The day in it that lacks one event has data.
    const { run } = await bench([19, 14, 5], [13])
    const asked = { firstDay: day(16), lastDay: day(11) }
    expect(await run(asked)).toMatchObject({
      firstDay: day(16),
      lastDay: day(11),
      days: 5,
      daysWithoutData: [day(14)],
      eventsMissingFromTheData: 25,
    })
    expect(await run()).toMatchObject({ daysWithoutData: [day(19), day(14)] })
  })

  it("are refused when one is locked, and then no locked day is read and no run counts", async () => {
    const { tools, run, tries } = await bench()
    const reads = await watchReads(tools)
    const asked: [input: object, locked: number][] = [
      [{ firstDay: day(8), lastDay: day(8) }, 8],
      [{ firstDay: day(12), lastDay: day(1) }, 8],
      [{ firstDay: day(3), lastDay: day(1) }, 3],
      [{ lastDay: day(1) }, 8],
      [{ lastDay: day(1), lastDays: 2 }, 8],
      // Without a last day: the newest days, as whoever names only the first one means them.
      [{ firstDay: day(8) }, 8],
      [{ firstDay: day(3) }, 3],
      // Today has no data yet, and is locked like the days before it.
      [{ firstDay: day(0) }, 0],
    ]
    for (const [input, locked] of asked)
      expect(await run(input), JSON.stringify(input)).toMatchObject({
        refused: "locked",
        error: `${day(locked)} is locked. The open days are ${day(20)} to ${day(9)}. A rule reads the locked weeks once, with backtest_look.`,
      })
    expect(reads.days()).toBe(0)
    expect(await tries()).toBe(0)
  })

  it("stay the open ones when a request for locked days gets as far as the service", async () => {
    const { tools, asker } = await bench()
    const reads = await watchReads(tools)
    const start = {
      datasetId: SAMPLE_DATASET,
      locked: false,
      rule: RULE,
      reaction: BOT_REACTION,
      to: TODAY,
    }
    expect(
      await runHere({ ...start, from: TODAY - 12 * DAY }, ASKED, asker)
    ).toMatchObject({ value: { firstDay: day(12), lastDay: day(9), days: 4 } })
    expect(reads.days()).toBe(4)
    expect(
      await runHere({ ...start, from: TODAY - 8 * DAY }, ASKED, asker)
    ).toMatchObject({ refusal: { reason: "no_days" } })
    expect(reads.lockedDays()).toBe(0)
  })

  it("are refused in words when they are none", async () => {
    const { run, tries } = await bench()
    const refusals: [input: object, error: RegExp][] = [
      [{ firstDay: day(12), lastDays: 3 }, /not both/],
      [{ firstDay: "2026-02-31" }, /no day 2026-02-31/],
      [{ firstDay: day(12), lastDay: day(15) }, /before the first/],
      [{ lastDay: "2020-01-01" }, /No open day lies between/],
    ]
    for (const [input, error] of refusals)
      expect(await run(input), JSON.stringify(input)).toMatchObject({
        error: expect.stringMatching(error) as string,
      })
    expect(await tries()).toBe(0)
  })
})

/** A bench with a rule that is final and was tried on the open days, and its one look. */
async function lookBench(empty: readonly number[] = []) {
  const database = await openTestDatabase()
  onTestFinished(() => database.close())
  await ensureSchema(database.db)
  const one = await bench(empty)
  const { tools, asker, run } = one
  const backtest = {
    ...tools.backtest,
    database: () => Promise.resolve(database.db),
  }
  const saved = await commit(backtest, { name: "Final", rule: RULE })
  if (!saved.ok) throw new Error(saved.refusal.error)
  await run()
  return {
    ...one,
    ruleId: saved.value.rule.id,
    asker: { ...asker, tools: { ...tools, backtest } },
    /** What `backtest_look` does. */
    look: async (input: { checks?: boolean } = {}) => {
      const answer = await runHere(
        {
          datasetId: SAMPLE_DATASET,
          locked: true,
          ruleId: saved.value.rule.id,
          reaction: BOT_REACTION,
        },
        { ...ASKED, ...input },
        { ...asker, tools: { ...tools, backtest } }
      )
      return answer.ok
        ? (answer.value as Record<string, unknown>)
        : { refused: answer.refusal.reason }
    },
  }
}

it("names the locked days that a look tested, and says how many it only learned from", async () => {
  const { look, result } = await lookBench([15, 5])
  const answer = await look()
  expect(answer).toMatchObject({
    isLockedLook: true,
    firstDay: day(8),
    lastDay: day(1),
    days: 7,
    daysWithoutData: [day(5)],
    openDaysToLearnFrom: 11,
  })
  expect(await result(answer.run)).toEqual(answer)
})

it("runs a look as a job, and the log of changes keeps its id", async () => {
  const { asker, ruleId, result } = await lookBench()
  const answer = await invoke(
    "backtest_look",
    { dataset: SAMPLE_DATASET, ruleId, asJob: true },
    asker
  )
  if (!answer.ok) throw new Error(answer.refusal.error)
  const { done } = answer.value.value as { done: string }
  expect(done).toMatch(/^The look is used up.*"state":"running"/)
  const run = /"run":"([^"]+)"/.exec(done)?.[1]
  await Promise.all(asker.tools.goingOn)
  expect(await result(run)).toMatchObject({
    state: "done",
    run,
    isLockedLook: true,
    days: 8,
  })
})

it("refuses a largest trade below the smallest one, before the run counts", async () => {
  const { run, tries } = await bench()
  const account = { minTradeDollars: 5, maxTradeDollars: 2 }
  expect(await run({ account })).toMatchObject({ refused: "bad_sizes" })
  expect(await tries()).toBe(0)
})

it("says how the runs so far raise what a result has to make", async () => {
  const { run } = await bench()
  expect(await run()).toMatchObject({
    runsSoFar: 1,
    whatTheRunsSoFarAsk: expect.stringMatching(
      /^No run came before this one/
    ) as string,
  })
  await run()
  const third = await run()
  expect(third).toMatchObject({
    runsSoFar: 3,
    whatTheRunsSoFarAsk: expect.stringMatching(
      /^2 runs came before this one\. After 3 tries/
    ) as string,
  })
  expect(third.neededCentsAboveZero).toBeGreaterThan(
    third.neededCentsHadThisBeenTheFirstRun as number
  )
})

it("reads the money that was asked for in the units of the engine", () => {
  expect(
    accountOf({
      startDollars: 250,
      sizing: { kind: "dollars", dollars: 5 },
      minTradeDollars: 1,
      maxTradeDollars: 12.5,
      mostContracts: 2.5,
      followsEdge: { follows: false },
    })
  ).toEqual({
    start: 250_000_000,
    money: {
      sizing: { kind: "dollars", dollars: 5_000_000 },
      minTrade: 1_000_000,
      maxTrade: 12_500_000,
      edge: { follows: false, priorOrders: 1_000, halfLifeDays: 30 },
    },
    mostContracts: 2.5,
  })
})

/** A bench whose days do not arrive before `open` is called. */
async function held() {
  const one = await bench()
  const { store } = one.tools
  let letIn = (): void => undefined
  const gate = new Promise<void>((resolve) => {
    letIn = resolve
  })
  const read = store.read.bind(store)
  vi.spyOn(store, "read").mockImplementation(async (name) => {
    if (name.startsWith("datasets/shards/")) await gate
    return read(name)
  })
  return {
    ...one,
    open: async () => {
      letIn()
      await Promise.all(one.tools.goingOn)
    },
  }
}

/** Holds the checks of the next run back when they begin, for good unless `goOn` is called. */
async function holdChecks() {
  const { postChecks: check } = await vi.importActual<
    typeof import("../../lib/backtest/checks-run")
  >("../../lib/backtest/checks-run")
  let goOn = (): void => undefined
  const gate = new Promise<void>((resolve) => (goOn = resolve))
  const begun = new Promise<void>((begin) => {
    vi.mocked(postChecks).mockImplementationOnce(async (...asked) => {
      begin()
      await gate
      await check(...asked)
    })
  })
  return { begun, goOn: () => goOn() }
}

describe("a run as a job", () => {
  it("answers at once, goes on alone, and gives the answer that the request would have had", async () => {
    const { run, result, tries, open } = await held()
    const started = await run({ asJob: true, checks: true })
    expect(started).toMatchObject({ state: "running" })
    expect(await result(started.run)).toEqual(started)
    await open()

    const answer = await result(started.run)
    expect(answer).toMatchObject({
      state: "done",
      run: started.run,
      isSaved: true,
      checks: { summary: expect.any(String) as string },
    })
    // A second reading, and a run that was waited for.
    expect(await result(started.run)).toEqual(answer)
    expect(await tries()).toBe(1)
    expect(await (await bench()).run({ checks: true })).toEqual(answer)
  })

  it("keeps the answer of a run that was waited for too", async () => {
    const { run, result } = await bench()
    const answer = await run()
    expect(await result(answer.run)).toEqual(answer)
  })

  it("says that it was cut off, and that it counts", async () => {
    const { tools, run, result, tries } = await held()
    const started = await run({ asJob: true })
    tools.clock.now = tools.cutOffTs()
    expect(await result(started.run)).toMatchObject({ refused: "broke_off" })
    expect(await tries()).toBe(1)
  })

  it("says why it has no result, and does not count then", async () => {
    const { run, result, tries, open } = await held()
    const started = await run({
      asJob: true,
      rule: ruleWith({
        entry: { kind: "edge", minEdge: 0, odds: "model", numbers: "nightly" },
      }),
    })
    await open()
    expect(await result(started.run)).toMatchObject({
      refused: "no_result",
      error: expect.stringMatching(/none of these days has them yet/) as string,
    })
    expect(await tries()).toBe(0)
  })

  it("is at work until its checks are over, however long they take", async () => {
    const { tools, run, result } = await bench()
    const checks = await holdChecks()
    const started = await run({ asJob: true, checks: true })
    await checks.begun
    tools.clock.now += 600_000
    expect(await result(started.run)).toEqual(started)
    checks.goOn()
    await Promise.all(tools.goingOn)
    expect(await result(started.run)).toMatchObject({
      state: "done",
      checks: { summary: expect.any(String) as string },
    })
  })

  it("is not known under an id that no run has", async () => {
    const { result } = await bench()
    expect(await result("gone")).toMatchObject({ refused: "no_run" })
    expect(await result("../approvals")).toMatchObject({ refused: "bad_input" })
  })
})

describe("a run that is cut off during its checks", () => {
  const recordOf = async ({ backtest }: TestTools) =>
    (await readSetup(backtest)).datasets[0]?.runs[0]
  const NO_CHECKS = "The checks could not be worked out for this run."

  it("has its result in the record before they begin, and answers without them", async () => {
    const whole = await (await bench()).run({ checks: true })
    const { tools, run, result, tries } = await bench()
    const { begun } = await holdChecks()
    const started = await run({ asJob: true, checks: true })
    await begun
    expect((await recordOf(tools))?.end).toMatchObject({
      kind: "result",
      verdict: whole.verdict,
      ts: NOW,
    })
    expect(await result(started.run)).toEqual(started)
    tools.clock.now = tools.cutOffTs()
    expect(await result(started.run)).toEqual({ ...whole, checks: NO_CHECKS })
    expect(await tries()).toBe(1)
  })

  it("does not take the result of a rule's one look with it", async () => {
    const whole = await (await lookBench()).look()
    const { tools, look, result } = await lookBench()
    const { begun } = await holdChecks()
    void look({ checks: true })
    await begun
    tools.clock.now = tools.cutOffTs()
    expect(await result(whole.run)).toEqual({ ...whole, checks: NO_CHECKS })
  })

  it("has what the record has when the answer could not be kept either", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const { tools, run, result } = await bench()
    const { begun } = await holdChecks()
    const started = await run({ asJob: true, checks: true })
    vi.spyOn(tools.store, "write").mockRejectedValue(new Error("Down."))
    await begun
    tools.clock.now = tools.cutOffTs()
    expect(await result(started.run)).toMatchObject({
      state: "done",
      leftOut: expect.stringMatching(/the checks/) as string,
    })
  })

  it("answers without them at once when a fault ends them", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    vi.mocked(postChecks).mockRejectedValueOnce(new Error("A fault."))
    const { tools, run, result } = await bench()
    const started = await run({ asJob: true, checks: true })
    await Promise.all(tools.goingOn)
    expect(await result(started.run)).toMatchObject({
      state: "done",
      checks: NO_CHECKS,
    })
  })
})

describe("when the storage or the server fails", () => {
  const DOWN = new Error("The store is down.")
  const quiet = () =>
    vi.spyOn(console, "error").mockImplementation(() => undefined)

  /** Writes only the answers of runs. The record of runs is changed with `compareAndSwap`. */
  const loseNextAnswer = ({ store }: TestTools) =>
    vi.spyOn(store, "write").mockRejectedValueOnce(DOWN)

  /** The record takes the start of the next run, and not its end. */
  const loseNextEnd = ({ store }: TestTools) => {
    const swap = store.compareAndSwap.bind(store)
    vi.spyOn(store, "compareAndSwap")
      .mockRejectedValue(DOWN)
      .mockImplementationOnce(swap)
  }

  it("replays a run whose start could not be noted, and keeps its answer", async () => {
    quiet()
    const { tools, run, result, tries } = await bench()
    loseNextAnswer(tools)
    const answer = await run()
    expect(answer).toMatchObject({ state: "done", days: 12, isSaved: true })
    expect(await result(answer.run)).toEqual(answer)
    expect(await tries()).toBe(1)
  })

  it("does not use up a look for nothing when its start could not be noted", async () => {
    quiet()
    const { tools, look } = await lookBench()
    loseNextAnswer(tools)
    expect(await look()).toMatchObject({ state: "done", days: 8 })
    expect(await look()).toEqual({ refused: "already_looked" })
  })

  it("waits for a job that nobody could ask for", async () => {
    quiet()
    const { tools, run } = await bench()
    loseNextAnswer(tools)
    expect(await run({ asJob: true })).toMatchObject({ state: "done" })
    expect(tools.goingOn).toEqual([])
  })

  it("gives the answer when the record could not take the end, as the page does", async () => {
    quiet()
    const { tools, run, result, tries } = await bench()
    loseNextEnd(tools)
    const answer = await run()
    expect(answer).toMatchObject({ state: "done", isSaved: false })
    expect(await result(answer.run)).toEqual(answer)
    expect(await tries()).toBe(1)

    const one = await lookBench()
    loseNextEnd(one.tools)
    expect(await one.look()).toMatchObject({ days: 8, isSaved: false })
  })

  it("says why a run has no result when the record could not take that", async () => {
    quiet()
    const { tools, run } = await bench()
    loseNextEnd(tools)
    const numbers = { kind: "edge", minEdge: 0, odds: "model" } as const
    const rule = ruleWith({ entry: { ...numbers, numbers: "nightly" } })
    expect(await run({ rule })).toMatchObject({ refused: "no_result" })
  })

  it.each([{ asJob: true }, { asJob: false }])(
    "says at once that a run broke off, with $asJob for asJob",
    async (input) => {
      quiet()
      const { tools, run, result, tries } = await bench()
      vi.mocked(runTicket).mockRejectedValueOnce(new Error("A fault."))
      if (input.asJob) await run(input)
      else await expect(run(input)).rejects.toThrow("A fault.")
      await Promise.all(tools.goingOn)
      expect(await result("id-1")).toMatchObject({
        refused: "broke_off",
        error: expect.stringMatching(/Run it again/) as string,
      })
      expect(await tries()).toBe(1)
    }
  )

  it("does not ask for a second look when the one look broke off", async () => {
    quiet()
    const { look, result } = await lookBench()
    vi.mocked(runTicket).mockRejectedValueOnce(new Error("A fault."))
    await expect(look()).rejects.toThrow("A fault.")
    expect(await result("id-2")).toMatchObject({
      refused: "broke_off",
      error: expect.stringMatching(/cannot be run again/) as string,
    })
  })

  it("has the result from the record when the answer could not be kept", async () => {
    quiet()
    const whole = await (await bench()).run()
    const { tools, run, result, open } = await held()
    const started = await run({ asJob: true })
    loseNextAnswer(tools)
    await open()
    // The answer could still be on its way into the storage.
    expect(await result(started.run)).toEqual(started)
    tools.clock.now += 60_000
    const { leftOut, ...answer } = await result(started.run)
    expect(leftOut).toMatch(/halves, the months, the checks/)
    expect(whole).toMatchObject(answer)
    expect(answer).toMatchObject({
      state: "done",
      run: started.run,
      runsSoFar: 1,
      verdict: expect.any(String) as string,
      all: { trades: expect.any(Number) as number },
      account: { startDollars: 100 },
    })
    tools.clock.now = tools.cutOffTs()
    expect(await result(started.run)).toEqual({ leftOut, ...answer })
  })

  it("has the reason from the record when the answer could not be kept", async () => {
    quiet()
    const { tools, run, result, open } = await held()
    const numbers = { kind: "edge", minEdge: 0, odds: "model" } as const
    const rule = ruleWith({ entry: { ...numbers, numbers: "nightly" } })
    const started = await run({ asJob: true, rule })
    loseNextAnswer(tools)
    await open()
    tools.clock.now += 60_000
    expect(await result(started.run)).toMatchObject({ refused: "no_result" })
  })
})
