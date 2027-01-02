import type { BacktestResult } from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import { ruleHash } from "@ktrader/core/rules/schema"
import { runChecks } from "@ktrader/core/sim/robust"
import { SCORING } from "@ktrader/core/sim/scoring"
import { fairMarkets, ruleWith } from "@ktrader/core/sim/testing"
import { summarize } from "@ktrader/core/sim/stats"
import { triesBar } from "@ktrader/core/tries"
import { describe, expect, it } from "vitest"

import type {
  BacktestSetup,
  CommitAnswer,
  DatasetView,
  FinishAnswer,
  FinishRequest,
  JobRequest,
  JobView,
  PageResult,
  Refusal,
  RunTicket,
  StartRequest,
} from "./api"
import type { FromWorker, ToWorker } from "./messages"
import { createBench, noteWords, STOPPED } from "./store"
import type { BacktestApi, Reply, WorkerLike } from "./store"

const DAY = 86_400_000
const FIRST_DAY = Date.UTC(2026, 9, 5)
const RULE = ruleWith()

/** What crosses over to another thread is always a copy. */
const copy = <T>(value: T): T => structuredClone(value)

class FakeWorker implements WorkerLike {
  onmessage: WorkerLike["onmessage"] = null
  onerror: WorkerLike["onerror"] = null
  readonly told: ToWorker[] = []
  isRunning = true
  postMessage(message: ToWorker): void {
    this.told.push(copy(message))
  }
  terminate(): void {
    this.isRunning = false
  }
  post(message: FromWorker): void {
    this.onmessage?.call(null as never, { data: copy(message) } as MessageEvent)
  }
  crash(): void {
    this.onerror?.call(null as never, {} as ErrorEvent)
  }
}

const dataset = (tries = 0): DatasetView => ({
  info: {
    id: "sample-15m",
    title: "Sample contracts",
    kind: "updown",
    stepMs: 60_000,
    markets: 40,
    from: FIRST_DAY,
    to: FIRST_DAY + 10 * DAY,
    lockedFrom: FIRST_DAY + 7 * DAY,
    version: "v1",
    bytes: 4_000,
    source: "Made up for a test.",
  },
  days: [],
  emptyDays: [],
  opensTs: null,
  through: null,
  tries,
  runs: [],
  tested: [],
  looks: [],
  damaged: false,
})

const SETUP: BacktestSetup = {
  missing: [],
  problems: [],
  datasets: [dataset()],
  rules: [],
  gone: [],
}

const ticket = (id: string, locked = false, tried = 1): RunTicket => ({
  run: {
    id,
    ts: FIRST_DAY + 20 * DAY,
    datasetVersion: "v1",
    ruleHash: ruleHash(RULE),
    rule: RULE,
    reaction: BOT_REACTION,
    locked,
    from: FIRST_DAY,
    to: FIRST_DAY + 7 * DAY,
    end: null,
  },
  tried,
  dataset: {
    id: "sample-15m",
    title: "Sample contracts",
    version: "v1",
    lockedFrom: FIRST_DAY + 7 * DAY,
    from: FIRST_DAY,
    to: FIRST_DAY + 10 * DAY,
  },
  days: [0, 1].map((at) => ({
    name: `day-${at}.bin`,
    day: `2026-10-0${5 + at}`,
    from: FIRST_DAY + at * DAY,
    to: FIRST_DAY + (at + 1) * DAY,
    markets: 4,
    bytes: 400,
    locked: false,
  })),
})

const OPEN: StartRequest = {
  datasetId: "sample-15m",
  locked: false,
  rule: RULE,
  reaction: BOT_REACTION,
  from: FIRST_DAY,
  to: FIRST_DAY + 7 * DAY,
}
const LOOK: StartRequest = {
  datasetId: "sample-15m",
  locked: true,
  ruleId: "rule-1",
  reaction: BOT_REACTION,
}

const REFUSED: Refusal = {
  reason: "already_looked",
  error: "This rule has had its look at the locked weeks.",
}

const stats = summarize([])
const RESULT = {
  datasetId: "sample-15m",
  datasetVersion: "v1",
  rule: RULE,
  reaction: BOT_REACTION,
  locked: false,
  all: stats,
  firstHalf: stats,
  secondHalf: stats,
  byMonth: [],
  byPrice: [],
  bySecondsLeft: [],
  equity: [{ ts: FIRST_DAY, pnl: 0 }],
  trades: [],
  unfilled: 0,
  verdict: "too_few",
  tried: 1,
  neededT: 2,
} satisfies BacktestResult

/** Each answer waits until the test gives it. */
function pending<T>() {
  const waiting: ((reply: Reply<T>) => void)[] = []
  return {
    ask: (): Promise<Reply<T>> =>
      new Promise((resolve) => {
        waiting.push(resolve)
      }),
    answer(reply: Reply<T>): void {
      const next = waiting.shift()
      if (!next) throw new Error("nobody asked")
      next(reply)
    },
    waiting: () => waiting.length,
  }
}

const isNotAsked = () => Promise.reject(new Error("Nobody asks for this here."))
/** For a page that runs every test itself. */
const NO_JOBS = {
  setup: isNotAsked,
  startJob: isNotAsked,
  readJob: isNotAsked,
}

const settle = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve))

function setup({ hasWorkers = true } = {}) {
  const workers: FakeWorker[] = []
  const starts = pending<RunTicket>()
  const finishes = pending<FinishAnswer>()
  const commits = pending<CommitAnswer>()
  const asked: StartRequest[] = []
  const reported: { runId: string; request: FinishRequest }[] = []
  const api: BacktestApi = {
    ...NO_JOBS,
    start(request) {
      asked.push(request)
      return starts.ask()
    },
    finish(runId, request) {
      reported.push({ runId, request })
      return finishes.ask()
    },
    commit: () => commits.ask(),
  }
  const bench = createBench({
    setup: SETUP,
    api,
    origin: () => "https://ktrader.test",
    createWorker() {
      if (!hasWorkers) throw new ReferenceError("Worker is not defined")
      const worker = new FakeWorker()
      workers.push(worker)
      return worker
    },
  })
  let changes = 0
  const forget = bench.subscribe(() => {
    changes += 1
  })
  /** Asks for a run and lets the server say yes. */
  async function begin(request = OPEN, id = "run-1"): Promise<FakeWorker> {
    void bench.start(request, DEFAULT_ACCOUNT)
    starts.answer({ ok: true, value: ticket(id, request.locked) })
    await settle()
    const worker = workers.at(-1)
    if (!worker) throw new Error("no worker")
    return worker
  }
  return {
    bench,
    workers,
    starts,
    finishes,
    commits,
    asked,
    reported,
    begin,
    forget,
    changes: () => changes,
  }
}

/** The checks of a few made-up contracts. The bench only has to carry them. */
const CHECKS = runChecks({
  rule: RULE,
  reaction: BOT_REACTION,
  dataset: { id: "sample-15m", version: "v1", lockedFrom: Infinity },
  markets: fairMarkets({ seed: 1, count: 8, bars: 15, stepMs: 60_000 }),
  locked: false,
  tried: 1,
})

const done = (runId = "run-1"): Extract<FromWorker, { type: "done" }> => ({
  type: "done",
  runId,
  result: RESULT,
  bar: triesBar(RESULT.all, 1),
})

describe("the bench", () => {
  it("asks the server first, then gives the worker the server's ticket", async () => {
    const { bench, asked, starts, workers } = setup()
    expect(bench.get().progress).toEqual({ phase: "idle" })
    void bench.start(OPEN, DEFAULT_ACCOUNT)
    expect(bench.get().progress).toEqual({ phase: "starting", locked: false })
    expect(asked).toEqual([OPEN])
    expect(workers).toHaveLength(0)

    starts.answer({ ok: true, value: ticket("run-1") })
    await settle()
    expect(workers).toHaveLength(1)
    expect(workers[0]?.told).toEqual([
      {
        type: "run",
        origin: "https://ktrader.test",
        ticket: ticket("run-1"),
        account: DEFAULT_ACCOUNT,
      },
    ])
    expect(bench.get().progress).toEqual({
      phase: "loading",
      ticket: ticket("run-1"),
      loaded: 0,
      total: 800,
      days: 0,
      ofDays: 2,
      isRecount: false,
    })
  })

  it("follows the worker from the first day to the result", async () => {
    const { bench, begin, reported, finishes } = setup()
    const worker = await begin()
    worker.post({
      type: "loading",
      runId: "run-1",
      loaded: 400,
      total: 800,
      days: 1,
      ofDays: 2,
    })
    expect(bench.get().progress).toMatchObject({
      phase: "loading",
      loaded: 400,
      days: 1,
    })
    worker.post({ type: "running", runId: "run-1" })
    expect(bench.get().progress).toEqual({
      phase: "running",
      ticket: ticket("run-1"),
      isRecount: false,
    })
    expect(bench.get().outcome).toBeNull()

    worker.post(done())
    expect(bench.get().progress).toEqual({ phase: "idle" })
    expect(bench.get().outcome).toEqual({
      ticket: ticket("run-1"),
      result: RESULT,
      bar: triesBar(RESULT.all, 1),
      checks: "working",
      saved: "saving",
    })
    // The run is over. Its worker stays on for the checks of the result.
    expect(worker.isRunning).toBe(true)
    // The server gets the summary and the verdict, under the run's own name.
    expect(reported).toEqual([
      {
        runId: "run-1",
        request: {
          datasetId: "sample-15m",
          end: {
            ...{ kind: "result", stats: RESULT.all, verdict: "too_few" },
            scoring: SCORING,
          },
        },
      },
    ])
    finishes.answer({ ok: true, value: { dataset: dataset(1) } })
    await settle()
    expect(bench.get().outcome?.saved).toBe("saved")
    expect(bench.get().setup.datasets[0]?.tries).toBe(1)
  })

  it("says when the server did not take the result, and sends it again when asked", async () => {
    const { bench, begin, reported, finishes } = setup()
    const worker = await begin()
    worker.post(done())
    finishes.answer({ ok: false, refusal: "offline" })
    await settle()
    expect(bench.get().outcome?.saved).toEqual({
      problem: "The server did not answer. Check the connection and try again.",
    })
    // The result stays on the page all the while.
    expect(bench.get().outcome?.result).toEqual(RESULT)

    void bench.saveAgain()
    expect(bench.get().outcome?.saved).toBe("saving")
    expect(reported).toHaveLength(2)
    expect(reported[1]).toEqual(reported[0])
    finishes.answer({ ok: true, value: { dataset: dataset(1) } })
    await settle()
    expect(bench.get().outcome?.saved).toBe("saved")
    // Once it is saved there is nothing to send again.
    await bench.saveAgain()
    expect(reported).toHaveLength(2)
  })

  it("shows the server's no and starts no worker", async () => {
    const { bench, starts, workers, reported } = setup()
    void bench.start(LOOK, DEFAULT_ACCOUNT)
    expect(bench.get().progress).toEqual({ phase: "starting", locked: true })
    starts.answer({ ok: false, refusal: REFUSED })
    await settle()
    expect(bench.get()).toMatchObject({
      progress: { phase: "idle" },
      note: { kind: "refused", text: REFUSED.error, lookUsed: false },
    })
    void bench.start(OPEN, DEFAULT_ACCOUNT)
    expect(bench.get().note).toBeNull()
    starts.answer({ ok: false, refusal: "offline" })
    await settle()
    expect(bench.get().note).toEqual({
      kind: "refused",
      text: "The server did not answer. Check the connection and try again. The run may have been written down. If so, it counts as a try.",
      lookUsed: false,
      isTry: null,
    })
    expect(workers).toHaveLength(0)
    expect(reported).toHaveLength(0)
  })

  it("runs one at a time", async () => {
    const { bench, begin, asked, workers } = setup()
    void bench.start(OPEN, DEFAULT_ACCOUNT)
    void bench.start(OPEN, DEFAULT_ACCOUNT)
    expect(asked).toHaveLength(1)
    const { starts } = setup()
    expect(starts.waiting()).toBe(0)

    const other = setup()
    const worker = await other.begin()
    await other.bench.start(OPEN, DEFAULT_ACCOUNT)
    worker.post({ type: "running", runId: "run-1" })
    await other.bench.start(LOOK, DEFAULT_ACCOUNT)
    expect(other.asked).toHaveLength(1)
    expect(other.workers).toHaveLength(1)
    expect(workers).toHaveLength(0)
    void begin
  })

  it("stops a run by ending its worker, and tells the server", async () => {
    const { bench, begin, reported, finishes } = setup()
    const worker = await begin()
    worker.post({ type: "running", runId: "run-1" })
    bench.stop()
    expect(worker.isRunning).toBe(false)
    expect(bench.get()).toMatchObject({
      progress: { phase: "idle" },
      outcome: null,
      note: { kind: "stopped", text: STOPPED, lookUsed: false },
    })
    expect(reported).toEqual([
      {
        runId: "run-1",
        request: {
          datasetId: "sample-15m",
          end: { kind: "problem", problem: STOPPED },
        },
      },
    ])
    // What the worker still had on its way changes nothing.
    worker.post(done())
    worker.crash()
    expect(bench.get().outcome).toBeNull()
    expect(bench.get().note?.kind).toBe("stopped")
    expect(reported).toHaveLength(1)
    finishes.answer({ ok: true, value: { dataset: dataset(0) } })
    await settle()

    // The page is free for the next run at once.
    const next = await begin(OPEN, "run-2")
    expect(next).not.toBe(worker)
    expect(bench.get().note).toBeNull()
    bench.stop()
    bench.stop()
    expect(reported).toHaveLength(2)
  })

  it("says that a stopped run is no try only once the server has written that down", async () => {
    const { bench, begin, finishes } = setup()
    await begin()
    bench.stop()
    expect(bench.get().note?.isTry).toBeNull()
    finishes.answer({ ok: true, value: { dataset: dataset(0) } })
    await settle()
    expect(bench.get().note?.isTry).toBe(false)
    expect(bench.get().setup.datasets[0]?.tries).toBe(0)
  })

  it("says that a stopped run counts when the server did not hear of the stop", async () => {
    const { bench, begin, finishes } = setup()
    await begin()
    bench.stop()
    finishes.answer({ ok: false, refusal: "offline" })
    await settle()
    // The server wrote the run down when it started, and that stands.
    expect(bench.get().note).toMatchObject({ kind: "stopped", isTry: true })
    expect(bench.get().setup.datasets[0]?.tries).toBe(1)
  })

  it("does not put the answer about an earlier run on the note of a later one", async () => {
    const { bench, begin, finishes } = setup()
    await begin()
    bench.stop()
    await begin(OPEN, "run-2")
    bench.stop()
    finishes.answer({ ok: false, refusal: "offline" })
    await settle()
    expect(bench.get().note?.isTry).toBeNull()
    finishes.answer({ ok: true, value: { dataset: dataset(1) } })
    await settle()
    expect(bench.get().note?.isTry).toBe(false)
  })

  it("knows whether a run counts that was stopped while the server was being asked", async () => {
    const { bench, starts, finishes } = setup()
    void bench.start(OPEN, DEFAULT_ACCOUNT)
    bench.stop()
    expect(bench.get().note?.isTry).toBeNull()
    starts.answer({ ok: true, value: ticket("run-1") })
    await settle()
    finishes.answer({ ok: false, refusal: "offline" })
    await settle()
    expect(bench.get().note?.isTry).toBe(true)
    // The server said no, so there was no run to count.
    void bench.start(OPEN, DEFAULT_ACCOUNT)
    bench.stop()
    starts.answer({ ok: false, refusal: REFUSED })
    await settle()
    expect(bench.get().note).toMatchObject({ kind: "stopped", isTry: false })
    // No answer at all: the server may have written the run down.
    void bench.start(OPEN, DEFAULT_ACCOUNT)
    bench.stop()
    starts.answer({ ok: false, refusal: "offline" })
    await settle()
    expect(bench.get().note).toMatchObject({ kind: "stopped", isTry: null })
  })

  it("says in words whether a run counts and when a look was used up", () => {
    const note = { kind: "stopped", text: STOPPED, lookUsed: false } as const
    expect(noteWords({ ...note, isTry: false })).toBe(
      "It showed no result, so it does not count as a try."
    )
    expect(noteWords({ ...note, isTry: true })).toMatch(
      /did not confirm.*expect it to count as a try/
    )
    expect(noteWords({ ...note, isTry: null })).toMatch(/counts as a try until/)
    expect(noteWords({ ...note, lookUsed: true, isTry: false })).toMatch(
      /used up when the run started/
    )
    expect(
      noteWords({
        kind: "refused",
        text: "Not now.",
        lookUsed: false,
        isTry: null,
      })
    ).toBe("Not now.")
  })

  it("says that a stopped look at the locked weeks is used up", async () => {
    const { bench, begin } = setup()
    await begin(LOOK)
    bench.stop()
    expect(bench.get().note).toEqual({
      kind: "stopped",
      text: STOPPED,
      lookUsed: true,
      isTry: null,
    })
  })

  it("can be stopped while the server is still being asked", async () => {
    const { bench, starts, workers, reported } = setup()
    void bench.start(OPEN, DEFAULT_ACCOUNT)
    bench.stop()
    expect(bench.get()).toMatchObject({
      progress: { phase: "idle" },
      note: { kind: "stopped", lookUsed: false },
    })
    // The server had counted it by then, so it hears that the run was stopped.
    starts.answer({ ok: true, value: ticket("run-1") })
    await settle()
    expect(workers).toHaveLength(0)
    expect(reported.map(({ runId, request }) => [runId, request.end])).toEqual([
      ["run-1", { kind: "problem", problem: STOPPED }],
    ])
    expect(bench.get().progress).toEqual({ phase: "idle" })

    // A look only counts as used when the server had said yes to it.
    void bench.start(LOOK, DEFAULT_ACCOUNT)
    bench.stop()
    expect(bench.get().note).toBeNull()
    starts.answer({ ok: true, value: ticket("run-2", true) })
    await settle()
    expect(bench.get().note).toEqual({
      kind: "stopped",
      text: STOPPED,
      lookUsed: true,
      isTry: null,
    })
    void bench.start(LOOK, DEFAULT_ACCOUNT)
    bench.stop()
    starts.answer({ ok: false, refusal: REFUSED })
    await settle()
    expect(bench.get().note).toBeNull()
    // Without an answer nobody knows, and the owner has to hear that.
    void bench.start(LOOK, DEFAULT_ACCOUNT)
    bench.stop()
    starts.answer({ ok: false, refusal: "offline" })
    await settle()
    expect(bench.get().note?.text).toMatch(
      /If so, it counts as a try and the look is used up\.$/
    )
    expect(workers).toHaveLength(0)
  })

  it("gives up in words when the worker fails, breaks or cannot be made", async () => {
    const failed = setup()
    const worker = await failed.begin()
    worker.post({
      type: "failed",
      runId: "run-1",
      problem: "This data does not say where Bitcoin was.",
    })
    expect(failed.bench.get()).toMatchObject({
      progress: { phase: "idle" },
      note: {
        kind: "failed",
        text: "This data does not say where Bitcoin was.",
        lookUsed: false,
      },
    })
    expect(worker.isRunning).toBe(false)
    expect(failed.reported[0]?.request.end).toEqual({
      kind: "problem",
      problem: "This data does not say where Bitcoin was.",
    })

    const broken = setup()
    const second = await broken.begin(LOOK)
    second.crash()
    expect(broken.bench.get().note).toEqual({
      kind: "failed",
      text: "The run broke off inside the browser. Start it again.",
      lookUsed: true,
      isTry: null,
    })
    expect(second.isRunning).toBe(false)
    expect(broken.reported).toHaveLength(1)

    const none = setup({ hasWorkers: false })
    void none.bench.start(OPEN, DEFAULT_ACCOUNT)
    none.starts.answer({ ok: true, value: ticket("run-1") })
    await settle()
    expect(none.bench.get()).toMatchObject({
      progress: { phase: "idle" },
      note: {
        kind: "failed",
        text: "This browser cannot run a test in the background, so the run did not start.",
      },
    })
    expect(none.reported).toHaveLength(1)
  })

  it("takes no word from a worker about another run", async () => {
    const { bench, begin } = setup()
    const worker = await begin()
    worker.post(done("run-0"))
    worker.post({ type: "failed", runId: "run-9", problem: "Not this one." })
    worker.post({ type: "running", runId: "run-9" })
    expect(bench.get()).toMatchObject({
      progress: { phase: "loading" },
      outcome: null,
      note: null,
    })
  })

  it("keeps the last result on the page while the next run is under way", async () => {
    const { bench, begin, finishes } = setup()
    const first = await begin()
    first.post(done())
    finishes.answer({ ok: true, value: { dataset: dataset(1) } })
    await settle()

    const second = await begin(OPEN, "run-2")
    expect(bench.get().outcome?.ticket.run.id).toBe("run-1")
    second.post({ ...done("run-2"), result: { ...RESULT, tried: 2 } })
    expect(bench.get().outcome).toMatchObject({
      ticket: { run: { id: "run-2" } },
      result: { tried: 2 },
      saved: "saving",
    })
    // A late answer about the first run does not mark the second as saved.
    const third = await begin(OPEN, "run-3")
    third.post(done("run-3"))
    finishes.answer({ ok: true, value: { dataset: dataset(2) } })
    await settle()
    expect(bench.get().outcome).toMatchObject({
      ticket: { run: { id: "run-3" } },
      saved: "saving",
    })
    expect(bench.get().setup.datasets[0]?.tries).toBe(2)
  })

  it("commits a rule and takes over the saved rules, or says what went wrong", async () => {
    const { bench, commits } = setup()
    const saved = {
      id: "rule-1",
      name: "Always yes",
      rule: RULE,
      ruleHash: ruleHash(RULE),
      updatedTs: 1,
      committedTs: 1,
    }
    const committing = bench.commit({ name: "Always yes", rule: RULE })
    commits.answer({ ok: true, value: { rule: saved, rules: [saved] } })
    expect(await committing).toBeNull()
    expect(bench.get().setup.rules).toEqual([saved])

    const refused = bench.commit({ name: "", rule: RULE })
    commits.answer({
      ok: false,
      refusal: { reason: "bad_request", error: "Give the rule a name." },
    })
    expect(await refused).toBe("Give the rule a name.")
    expect(bench.get().setup.rules).toEqual([saved])
  })

  it("tells whoever listens about every change, until they leave", async () => {
    const { bench, begin, forget, changes } = setup()
    const worker = await begin()
    const before = changes()
    expect(before).toBeGreaterThan(0)
    worker.post({ type: "running", runId: "run-1" })
    expect(changes()).toBe(before + 1)
    forget()
    bench.stop()
    expect(changes()).toBe(before + 1)
  })
})

describe("the same result with other money", () => {
  const more = { ...DEFAULT_ACCOUNT, start: 5_000_000_000 }
  const richer = { ...RESULT, unfilled: 3 }

  it("replays the same ticket, keeps its place in the record and tells the server nothing", async () => {
    const { bench, begin, asked, reported, finishes, workers } = setup()
    const first = await begin()
    first.post(done())
    finishes.answer({ ok: true, value: { dataset: dataset(1) } })
    await settle()

    bench.recount(more)
    expect(workers).toHaveLength(2)
    expect(workers[1]?.told).toEqual([
      {
        type: "run",
        origin: "https://ktrader.test",
        ticket: ticket("run-1"),
        account: more,
      },
    ])
    expect(bench.get().progress).toMatchObject({
      phase: "loading",
      isRecount: true,
    })
    // The last result stays until the new one is there.
    expect(bench.get().outcome?.result).toEqual(RESULT)
    workers[1]?.post({ type: "running", runId: "run-1" })
    expect(bench.get().progress).toMatchObject({
      phase: "running",
      isRecount: true,
    })
    workers[1]?.post({ ...done(), result: richer })
    expect(bench.get()).toMatchObject({
      progress: { phase: "idle" },
      outcome: { result: richer, saved: "saved" },
      note: null,
    })
    expect(bench.get().setup.datasets[0]?.tries).toBe(1)
    expect(asked).toHaveLength(1)
    expect(reported).toHaveLength(1)
  })

  it("leaves the run and its result alone when it is stopped or breaks off", async () => {
    const { bench, begin, reported, workers } = setup()
    const first = await begin()
    first.post(done())

    bench.recount(more)
    bench.stop()
    expect(workers[1]?.isRunning).toBe(false)
    const { note, outcome } = bench.get()
    expect(outcome?.result).toEqual(RESULT)
    expect(note && noteWords(note)).toBe(
      "The result below is the one from before."
    )

    bench.recount(more)
    expect(bench.get().note).toBeNull()
    workers[2]?.crash()
    const broken = bench.get().note
    expect(broken && noteWords(broken)).toBe(
      "The run broke off inside the browser. Start it again. The result below is the one from before."
    )
    // Only the first run was reported, as a result.
    expect(reported.map(({ request }) => request.end.kind)).toEqual(["result"])
  })

  it("does nothing without a result, during a run, or for a look at the locked weeks", async () => {
    const { bench, begin, workers } = setup()
    bench.recount(more)
    expect(workers).toHaveLength(0)
    const first = await begin()
    bench.recount(more)
    expect(workers).toHaveLength(1)
    first.post(done())

    const look = setup()
    const worker = await look.begin(LOOK)
    worker.post(done())
    look.bench.recount(more)
    expect(look.workers).toHaveLength(1)
  })
})

describe("the checks of a result", () => {
  const more = { ...DEFAULT_ACCOUNT, start: 5_000_000_000 }
  const checks = (runId = "run-1"): FromWorker => ({
    type: "checks",
    runId,
    checks: CHECKS,
  })

  it("come from the worker of the result, which is ended when they are there", async () => {
    const { bench, begin, reported, changes } = setup()
    const worker = await begin()
    worker.post(done())
    expect(bench.get().outcome?.checks).toBe("working")
    expect(worker.isRunning).toBe(true)

    const before = changes()
    worker.post(checks())
    expect(bench.get().outcome?.checks).toEqual(CHECKS)
    expect(worker.isRunning).toBe(false)
    expect(changes()).toBe(before + 1)
    // The run was over before: it stays idle, and the server heard of one result.
    expect(bench.get()).toMatchObject({
      progress: { phase: "idle" },
      note: null,
    })
    expect(reported.map(({ request }) => request.end.kind)).toEqual(["result"])
  })

  it("are missing, and the result stands, when the worker could not work them out or broke at them", async () => {
    const failed = setup()
    const worker = await failed.begin()
    worker.post(done())
    worker.post({ type: "checks", runId: "run-1", checks: null })
    expect(failed.bench.get().outcome).toMatchObject({
      result: RESULT,
      checks: null,
    })
    expect(worker.isRunning).toBe(false)

    const broken = setup()
    const second = await broken.begin()
    second.post(done())
    second.crash()
    expect(broken.bench.get()).toMatchObject({
      progress: { phase: "idle" },
      outcome: { result: RESULT, checks: null },
      // The run did not break off: it had its result.
      note: null,
    })
    expect(second.isRunning).toBe(false)
    expect(broken.reported.map(({ request }) => request.end.kind)).toEqual([
      "result",
    ])
  })

  it("keep their place whichever comes first, they or the server's answer", async () => {
    const early = setup()
    const first = await early.begin()
    first.post(done())
    first.post(checks())
    early.finishes.answer({ ok: true, value: { dataset: dataset(1) } })
    await settle()
    expect(early.bench.get().outcome).toMatchObject({
      checks: CHECKS,
      saved: "saved",
    })

    const late = setup()
    const second = await late.begin()
    second.post(done())
    late.finishes.answer({ ok: true, value: { dataset: dataset(1) } })
    await settle()
    expect(late.bench.get().outcome).toMatchObject({
      checks: "working",
      saved: "saved",
    })
    second.post(checks())
    expect(late.bench.get().outcome).toMatchObject({
      checks: CHECKS,
      saved: "saved",
    })
  })

  it("stay with a result that is counted again with other money", async () => {
    const { bench, begin, workers } = setup()
    const first = await begin()
    first.post(done())
    first.post(checks())

    bench.recount(more)
    const second = workers[1]
    second?.post({ ...done(), result: { ...RESULT, unfilled: 3 } })
    expect(bench.get().outcome).toMatchObject({
      result: { unfilled: 3 },
      checks: CHECKS,
    })
    // The trades are the same, so this worker is not kept for their checks.
    expect(second?.isRunning).toBe(false)
  })

  it("still arrive when the result was counted again in the meantime", async () => {
    const { bench, begin, workers } = setup()
    const first = await begin()
    first.post(done())

    bench.recount(more)
    workers[1]?.post({ ...done(), result: { ...RESULT, unfilled: 3 } })
    expect(bench.get().outcome).toMatchObject({
      result: { unfilled: 3 },
      checks: "working",
    })
    expect(first.isRunning).toBe(true)
    first.post(checks())
    expect(bench.get().outcome).toMatchObject({
      result: { unfilled: 3 },
      checks: CHECKS,
    })
    expect(first.isRunning).toBe(false)
  })

  it("still arrive when the next run was stopped or failed", async () => {
    const { bench, begin } = setup()
    const first = await begin()
    first.post(done())

    const second = await begin(OPEN, "run-2")
    second.post({ type: "running", runId: "run-2" })
    bench.stop()
    expect(second.isRunning).toBe(false)
    expect(first.isRunning).toBe(true)
    first.post(checks())
    expect(bench.get().outcome).toMatchObject({
      ticket: ticket("run-1"),
      checks: CHECKS,
    })
  })

  it("are only taken from the worker of the last result", async () => {
    const { bench, begin } = setup()
    const first = await begin()
    first.post(done())
    const second = await begin(OPEN, "run-2")
    second.post({ type: "running", runId: "run-2" })
    // The first result is still shown, and its checks are still wanted.
    expect(first.isRunning).toBe(true)

    second.post(done("run-2"))
    // Now the first result is gone, and nobody asks for its checks any more.
    expect(first.isRunning).toBe(false)
    first.post(checks())
    first.crash()
    expect(bench.get().outcome).toMatchObject({
      ticket: ticket("run-2"),
      checks: "working",
    })
    expect(bench.get().note).toBeNull()

    second.post(checks("run-2"))
    expect(bench.get().outcome?.checks).toEqual(CHECKS)
    expect(second.isRunning).toBe(false)
  })

  it("do not make a worker of a run that is still under way give up", async () => {
    const { bench, begin } = setup()
    const first = await begin()
    first.post(done())
    const second = await begin(OPEN, "run-2")
    first.post(checks())
    expect(bench.get().outcome?.checks).toEqual(CHECKS)
    expect(second.isRunning).toBe(true)
    expect(bench.get().progress).toMatchObject({ phase: "loading" })
  })
})

describe("a run on the server", () => {
  const START = { ...OPEN, locked: false } as JobRequest["start"]
  const RUNNING: JobView = {
    state: "running",
    run: "run-1",
    startedTs: FIRST_DAY,
    endsBy: FIRST_DAY + 800_000,
  }
  const PAGE: PageResult = {
    ticket: ticket("run-1"),
    result: RESULT,
    bar: triesBar(RESULT.all, 1),
    checks: CHECKS,
    isSaved: true,
  }
  const DONE: JobView = { state: "done", page: PAGE }
  const ON_SERVER = {
    phase: "on_server",
    run: "run-1",
    startedTs: RUNNING.startedTs,
    endsBy: RUNNING.endsBy,
  }

  /** A page that waits for the server only when the test lets time pass. */
  function jobs() {
    const startJobs = pending<JobView>()
    const reads = pending<JobView>()
    const asked: (JobRequest | string)[] = []
    const waits: (() => void)[] = []
    let tries = 0
    const bench = createBench({
      setup: SETUP,
      api: {
        start: isNotAsked,
        finish: isNotAsked,
        commit: isNotAsked,
        setup: () =>
          Promise.resolve({
            ok: true,
            value: { ...SETUP, datasets: [dataset(tries)] },
          }),
        startJob(request) {
          asked.push(request)
          return startJobs.ask()
        },
        readJob(run) {
          asked.push(run)
          return reads.ask()
        },
      },
      createWorker: () => {
        throw new Error("The server runs this test.")
      },
      origin: () => "https://ktrader.test",
      wait: () => new Promise<void>((resolve) => void waits.push(resolve)),
    })
    const say = async (reply: Reply<JobView>) => {
      reads.answer(reply)
      await settle()
    }
    return {
      ...{ bench, asked, startJobs, say },
      count: (now: number) => void (tries = now),
      pass: async () => {
        waits.shift()?.()
        await settle()
      },
      begin: async () => {
        void bench.startOnServer(START, DEFAULT_ACCOUNT)
        startJobs.answer({ ok: true, value: RUNNING })
        await settle()
      },
      tries: () => bench.get().setup.datasets[0]?.tries,
    }
  }

  it("is asked for until it has its result, which the page then shows as one of its own", async () => {
    const { bench, asked, startJobs, say, count, pass, tries } = jobs()
    void bench.startOnServer(START, DEFAULT_ACCOUNT)
    expect(bench.get().progress).toEqual({
      ...{ phase: "starting", locked: false, isOnServer: true },
    })
    count(1)
    startJobs.answer({ ok: true, value: RUNNING })
    await settle()
    expect(bench.get().progress).toEqual(ON_SERVER)
    // It counts from its start.
    expect(tries()).toBe(1)
    await pass()
    await say({ ok: true, value: RUNNING })
    expect(bench.get().progress).toEqual(ON_SERVER)
    await pass()
    await say({ ok: true, value: DONE })
    const { isSaved: _, ...page } = PAGE
    expect(bench.get()).toMatchObject({
      progress: { phase: "idle" },
      note: null,
    })
    expect(bench.get().outcome).toEqual({ ...page, saved: "saved" })
    expect(asked).toEqual([
      { start: START, account: DEFAULT_ACCOUNT },
      "run-1",
      "run-1",
    ])
  })

  it("is waited for through a break of the connection", async () => {
    const { bench, begin, say, pass } = jobs()
    await begin()
    await pass()
    await say({ ok: false, refusal: "offline" })
    await pass()
    await say({
      ...{ ok: false },
      refusal: { reason: "unreachable", error: "The server could not answer." },
    })
    expect(bench.get()).toMatchObject({ progress: ON_SERVER, note: null })
    await pass()
    await say({ ok: true, value: DONE })
    expect(bench.get().outcome?.result).toEqual(RESULT)
  })

  it("goes on when nobody waits any more, and is opened later", async () => {
    const { bench, begin, asked, say, pass } = jobs()
    await begin()
    bench.stop()
    const { progress, note } = bench.get()
    expect(progress).toEqual({ phase: "idle" })
    expect(note?.kind).toBe("left")
    expect(note && noteWords(note)).toBe(
      "The server goes on with it. Its result will be under Rules tried, behind Open."
    )
    await pass()
    expect(asked).toHaveLength(1)

    void bench.open("run-1")
    expect(bench.get()).toMatchObject({
      ...{ progress: { phase: "opening" }, note: null },
    })
    await say({ ok: true, value: RUNNING })
    expect(bench.get().progress).toEqual(ON_SERVER)
    await pass()
    await say({ ok: true, value: DONE })
    expect(bench.get().outcome?.ticket.run.id).toBe("run-1")
  })

  it("takes no answer that comes after the page stopped waiting", async () => {
    const { bench, begin, say, pass } = jobs()
    await begin()
    await pass()
    bench.stop()
    await say({ ok: true, value: DONE })
    expect(bench.get()).toMatchObject({
      ...{ progress: { phase: "idle" }, outcome: null, note: { kind: "left" } },
    })
  })

  it("says why it has no result, and what that costs", async () => {
    const wordsFor = async (reason: Refusal["reason"], error: string) => {
      const { bench, begin, say, pass } = jobs()
      await begin()
      await pass()
      await say({ ok: false, refusal: { reason, error } })
      const { note, progress } = bench.get()
      expect(progress).toEqual({ phase: "idle" })
      return note && { kind: note.kind, words: noteWords(note) }
    }
    expect(await wordsFor("no_result", "The data lacks the odds.")).toEqual({
      kind: "failed",
      words:
        "The data lacks the odds. It showed no result, so it does not count as a try.",
    })
    const broke = "This run broke off, and it counts as a try."
    expect(await wordsFor("broke_off", broke)).toEqual({
      ...{ kind: "failed", words: broke },
    })
  })

  it("says so when it cannot be opened, and keeps the result that is there", async () => {
    const { bench, begin, say, pass } = jobs()
    await begin()
    await pass()
    await say({ ok: true, value: DONE })
    void bench.open("run-0")
    const error = "Only the numbers of this test were kept."
    await say({ ok: false, refusal: { reason: "numbers_only", error } })
    const { note, outcome } = bench.get()
    expect(note?.kind).toBe("unopened")
    expect(note && noteWords(note)).toBe(error)
    expect(outcome?.result).toEqual(RESULT)
  })

  it("does not start when the server says no, also when the page had left it by then", async () => {
    const refusal: Refusal = { reason: "no_days", error: "No open day." }
    for (const isLeft of [false, true]) {
      const { bench, startJobs } = jobs()
      void bench.startOnServer(START, DEFAULT_ACCOUNT)
      if (isLeft) bench.stop()
      startJobs.answer({ ok: false, refusal })
      await settle()
      expect(bench.get()).toMatchObject({
        progress: { phase: "idle" },
        note: { kind: "refused", text: "No open day." },
      })
    }
  })

  it("runs alone: no second test starts, and none is opened", async () => {
    const { bench, begin, asked } = jobs()
    await begin()
    await bench.startOnServer(START, DEFAULT_ACCOUNT)
    await bench.start(OPEN, DEFAULT_ACCOUNT)
    await bench.open("run-0")
    expect(asked).toHaveLength(1)
  })

  it("can be sent to the record again when the server could not write it down", async () => {
    const { bench, begin, say, pass } = jobs()
    await begin()
    await pass()
    await say({
      ...{ ok: true },
      value: { state: "done", page: { ...PAGE, isSaved: false } },
    })
    expect(bench.get().outcome?.saved).toEqual({
      problem: "The server could not write the result down.",
    })
  })
})
