/**
 * One rule on one dataset, tested twice: by the Backtest page with its worker, and by
 * `backtest_run` on the server. Both start from what a person or a program types, so an
 * input that only one of them knows or reads in its own way fails here. Every trade is
 * compared, and that neither way gets at a locked day.
 */
import type * as Engine from "@ktrader/core/sim/backtest"
import { type BacktestInput, replayRun } from "@ktrader/core/sim/backtest"
import { ruleWith } from "@ktrader/core/sim/testing"
import { DATASETS, lockedFromAt } from "@ktrader/live/jobs/history"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { FIRST_ACCOUNT } from "../../lib/backtest/account"
import type { RunView } from "../../lib/backtest/api"
import type { FromWorker, ToWorker } from "../../lib/backtest/messages"
import { readRecord } from "../../lib/backtest/server/record"
import {
  type BacktestTools,
  commit,
  finishRun,
  readDay,
  readSetup,
  startRun,
} from "../../lib/backtest/server/service"
import {
  openRequest,
  type Settings,
  settingsFor,
} from "../../lib/backtest/settings"
import {
  createBench,
  type Outcome,
  type Reply,
  type WorkerLike,
} from "../../lib/backtest/store"
import {
  publishEarlierSample,
  publishSample,
  SAMPLE_DATASET,
  sampleDays,
} from "../../lib/backtest/testing"
import type { Answer } from "../http"
import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { readJob, startJob } from "./backtest-jobs"
import { plainResult } from "./backtests"
import { yes } from "./handler"
import { invoke } from "./invoke"

/** The made-up results here lie in the sealed weeks, so the seal is lifted. A test that shuts it sets null. */
const seal = vi.hoisted(() => ({ result: "made up" as string | null }))
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
beforeEach(() => void (seal.result = "made up"))

/** What the engine was handed in each run, all days together, whoever asked. Every test starts with none. */
const inputs = vi.hoisted((): BacktestInput[] => [])
/** As it is, and it notes what it gets day by day: a result names only its newest trades. */
vi.mock("@ktrader/core/sim/backtest", async (original) => {
  const real = await original<typeof Engine>()
  return {
    ...real,
    startBacktest: (
      ...[setup, facts]: Parameters<typeof real.startBacktest>
    ) => {
      const markets: BacktestInput["markets"][number][] = []
      inputs.push({ ...setup, markets })
      const run = real.startBacktest(setup, facts)
      return {
        ...run,
        add: (some, opensFrom) => {
          markets.push(...some)
          run.add(some, opensFrom)
        },
      } satisfies Engine.RunningBacktest
    },
  }
})
afterEach(() => void inputs.splice(0))

const DAY = 24 * 3_600_000
const TODAY = Math.floor(NOW / DAY) * DAY
const day = (daysAgo: number): string =>
  new Date(TODAY - daysAgo * DAY).toISOString().slice(0, 10)
/** Trades often here, in an account by the edge too, and earns less than the odds promise. */
const RULE = ruleWith({ entry: { kind: "edge", minEdge: 0, odds: "model" } })
const ORIGIN = "https://ktrader.test"

const EARLIER = 370

/** `perDay` made-up markets on each day. Our odds always lie 6¢ above the fair price, so RULE buys. */
const marketsOn = (firstDay: number, days: number, perDay: number) =>
  sampleDays({ firstDay, days, perDay }).map((markets) =>
    markets.map((market) => ({
      ...market,
      odds: market.ask.map((price) => Math.min(9_900, price + 600)),
    }))
  )

/**
 * Thirty open days and the ten newest locked. The same made-up markets every time: their
 * prices are fair and our odds always lie 6¢ higher, so stakes that follow the edge shrink.
 */
async function bench(): Promise<TestTools> {
  const tools = testTools()
  const published = await publishSample(
    tools.store,
    marketsOn(TODAY - 40 * DAY, 40, 24),
    TODAY - 10 * DAY
  )
  // And more than a year from before the dataset began.
  await publishEarlierSample(
    tools.store,
    published,
    sampleDays({
      firstDay: TODAY - (40 + EARLIER) * DAY,
      days: EARLIER,
      perDay: 4,
    })
  )
  return tools
}

afterEach(() => vi.unstubAllGlobals())

/** The service as the page's routes call it: for the person who looks at the page. `testTools` asks as an agent. */
const ofThePage = ({ backtest }: TestTools): BacktestTools => ({
  ...backtest,
  caller: "person",
})

/** `backtest.worker.ts` itself. What goes in and out is copied, as between two threads. */
async function openWorker(tools: TestTools): Promise<WorkerLike> {
  const backtest = ofThePage(tools)
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: (message: ToWorker) =>
      (globalThis as unknown as { onmessage(event: object): void }).onmessage({
        data: structuredClone(message),
      }),
    terminate: () => undefined,
  }
  vi.stubGlobal("onmessage", null)
  vi.stubGlobal("postMessage", (message: FromWorker) =>
    worker.onmessage?.call(
      worker as Worker,
      {
        data: structuredClone(message),
      } as MessageEvent
    )
  )
  vi.stubGlobal("fetch", async (address: string) => {
    const { pathname, searchParams } = new URL(address)
    const [dataset = "", name = ""] = pathname.split("/").slice(-2)
    const read = await readDay(backtest, dataset, name, searchParams.get("run"))
    return read.ok
      ? new Response(read.value.body.slice())
      : Response.json(read.refusal, { status: read.status })
  })
  vi.resetModules()
  await import("../../lib/backtest/backtest.worker")
  return worker
}

/**
 * The page: its form, its bench and its worker, with the service in place of the routes.
 *
 * @param isJob Whether the page hands the test to the server, and only waits for it.
 */
async function onThePage(
  tools: TestTools,
  typed: Partial<Settings>,
  isJob = false
): Promise<Outcome> {
  const backtest = ofThePage(tools)
  const setup = await readSetup(backtest)
  const [dataset] = setup.datasets
  const form = dataset && settingsFor(dataset, setup.rules)
  if (!dataset || !form) throw new Error("There is nothing to test on.")
  const asked = openRequest({ ...form, draft: RULE, ...typed }, dataset)
  if (!asked.ok) throw new Error(asked.problem.text)
  const reply = async <T>(answer: Promise<Answer<T>>): Promise<Reply<T>> => {
    const one = await answer
    if (!one.ok) throw new Error(one.refusal.error)
    return one
  }
  const worker = isJob ? null : await openWorker(tools)
  const context = { viewer: OWNER, tools: { ...tools, backtest } }
  /** As it comes out of a response. */
  const sent = async <T>(answer: Promise<Answer<T>>) =>
    JSON.parse(JSON.stringify(await reply(answer))) as Reply<T>
  const page = createBench({
    setup,
    api: {
      setup: () => reply(readSetup(backtest).then(yes)),
      startJob: (request) => sent(startJob(request, context)),
      readJob: (run) => sent(readJob(run, context)),
      start: (request) => reply(startRun(backtest, request)),
      finish: (run, request) => reply(finishRun(backtest, run, request)),
      commit: (request) => reply(commit(backtest, request)),
    } as Parameters<typeof createBench>[0]["api"],
    createWorker: () => {
      if (!worker) throw new Error("The server runs this test.")
      return worker
    },
    origin: () => ORIGIN,
    wait: () => Promise.all(tools.goingOn),
  })
  const ended = new Promise<Outcome>((resolve, reject) => {
    page.subscribe(() => {
      const { outcome, note } = page.get()
      if (note) reject(new Error(note.text))
      if (outcome?.saved === "saved" && outcome.checks !== "working")
        resolve(outcome)
    })
  })
  if (asked.request.locked) throw new Error("This is no look.")
  await (isJob
    ? page.startOnServer(asked.request, asked.account)
    : page.start(asked.request, asked.account))
  return ended
}

const CASES: {
  name: string
  typed: Partial<Settings>
  sent: Record<string, unknown>
}[] = [
  {
    name: "every open day, with what both open with",
    typed: {},
    sent: { firstDay: day(40) },
  },
  {
    name: "more than a year, from before the dataset began",
    typed: { firstDay: day(40 + EARLIER) },
    sent: { firstDay: day(40 + EARLIER) },
  },
  {
    name: "a period, a share of the account and a largest order, by hand",
    typed: {
      firstDay: day(35),
      lastDay: day(16),
      reaction: "hand",
      account: {
        ...FIRST_ACCOUNT,
        start: 250.5,
        sizing: "percent",
        amounts: { ...FIRST_ACCOUNT.amounts, percent: 7.5 },
        mostContracts: 20.25,
      },
    },
    sent: {
      firstDay: day(35),
      lastDay: day(16),
      by: "hand",
      account: {
        startDollars: 250.5,
        sizing: { kind: "percent", percent: 7.5 },
        mostContracts: 20.25,
      },
    },
  },
  {
    name: "sizes that follow the edge faster than unless asked",
    typed: { account: { ...FIRST_ACCOUNT, priorOrders: 5, halfLifeDays: 3 } },
    sent: {
      firstDay: day(40),
      account: { followsEdge: { priorOrders: 5, halfLifeDays: 3 } },
    },
  },
  {
    name: "sizes that do not follow the edge",
    typed: { account: { ...FIRST_ACCOUNT, follows: false } },
    sent: {
      firstDay: day(40),
      account: { followsEdge: { follows: false } },
    },
  },
]

/** The one run in the record, as both ways write it down. */
async function recorded({ store }: TestTools): Promise<RunView | undefined> {
  const record = await readRecord(store, OWNER, SAMPLE_DATASET)
  return record === "damaged" ? undefined : record.runs[0]
}

/** `backtest_run` with the same rule on days and markets that nobody has used yet. */
async function onTheServer(sent: Record<string, unknown>) {
  const tools = await bench()
  const answer = await invoke(
    "backtest_run",
    { dataset: SAMPLE_DATASET, rule: RULE, ...sent },
    { viewer: OWNER, tools, via: "cli", conversation: null }
  )
  if (!answer.ok) throw new Error(answer.refusal.error)
  return { answer: answer.value, run: await recorded(tools) }
}

// Each runs a period on the page and on the server, one of them more than 400 days: seconds on a busy machine.
it.each(CASES)(
  "gives the same result on the server as on the page: $name",
  async ({ typed, sent }) => {
    const tools = await bench()
    const outcome = await onThePage(tools, typed)
    const run = await recorded(tools)
    const server = await onTheServer({ ...sent, checks: true })

    // In the words of a program: the days, the numbers, the bar, the money and the checks.
    if (!outcome.checks || outcome.checks === "working")
      throw new Error("The page has no checks.")
    expect(server.answer).toEqual({
      kind: "done",
      value: {
        ...plainResult(outcome.ticket, outcome, outcome.checks),
        isSaved: true,
      },
    })
    // And in the engine's own units: what was asked, and what the record keeps of the result.
    expect(run?.end).toMatchObject({ kind: "result" })
    expect(server.run).toEqual({ ...run, onServer: true })
    // Every trade, in the same order: when it was bought and sold, at what price, and what it made.
    expect(inputs).toHaveLength(2)
    const [page = [], program] = inputs.map((input) => replayRun(input).trades)
    expect(page).toHaveLength(outcome.result.all.trades)
    expect(program).toEqual(page)
    expect(page.slice(-outcome.result.trades.length)).toEqual(
      outcome.result.trades
    )
    expect(outcome.result.account?.trades).toBeGreaterThan(50)
    if (sent.firstDay === day(40 + EARLIER))
      expect(outcome.ticket.days).toHaveLength(EARLIER + 30)
  },
  60_000
)

/** JSON has no minus zero. Any other number that gets lost on the way has to fail the test. */
const withoutMinusZero = <T>(value: T): T =>
  (typeof value === "number"
    ? value + 0
    : Array.isArray(value)
      ? value.map(withoutMinusZero)
      : typeof value === "object" && value !== null
        ? Object.fromEntries(
            Object.entries(value).map(([key, one]) => [
              key,
              withoutMinusZero(one),
            ])
          )
        : value) as T

it.each(CASES)(
  "shows the same when the page hands the test to the server: $name",
  async ({ typed }) => {
    const here = withoutMinusZero(await onThePage(await bench(), typed))
    const tools = await bench()
    const there = await onThePage(tools, typed, true)
    expect(there).toEqual({
      ...here,
      ticket: {
        ...here.ticket,
        run: {
          ...here.ticket.run,
          onServer: true,
          end: expect.any(Object) as object,
        },
      },
    })
    expect(there.ticket.run).toEqual(await recorded(tools))
    expect(there.result.account?.trades).toBeGreaterThan(50)
    expect(there.checks).toMatchObject({ real: there.result.all })
  },
  60_000
)

it.each(CASES.slice(1))(
  "has an input that moves the money: $name",
  async ({ sent }) => {
    const [usual, moved] = [await onTheServer({}), await onTheServer(sent)]
    expect(moved.run?.end).not.toEqual(usual.run?.end)
  },
  60_000
)

/**
 * Bitcoin's 15-minute windows from 6 December 2026 on, which one test of the strategy is
 * about. Two things hold them back:
 * - The seal (`packages/live/src/jobs/seal.ts`) keeps them from a program on any date, until
 *   the result of that test is recorded. The rest of it: `sealed.test.ts`.
 * - The lock of the newest four weeks (`lockedFromAt`) refuses a person and a program by the
 *   same code. For a person, and for a program once the seal is lifted, it is the only one.
 *   It moves on every Monday, so the first of these weeks opens on the page on 4 January
 *   2027, before that test has run.
 */
const SEALED = Date.UTC(2026, 11, 6)
const MONDAYS = [
  { at: NOW, open: "2026-11-29", shut: ["2026-11-30", "2026-12-06"] },
  {
    at: Date.UTC(2027, 0, 4),
    open: "2026-12-06",
    shut: ["2026-12-07", "2027-01-03"],
  },
  {
    at: Date.UTC(2027, 0, 11),
    open: "2026-12-13",
    shut: ["2026-12-14", "2027-01-10"],
  },
]
  .map((one) => ({ ...one, on: new Date(one.at).toISOString().slice(0, 10) }))
  .flatMap((one) => [
    { ...one, seal: "shut", result: null },
    { ...one, seal: "lifted", result: "made up" },
  ])

/** Made-up markets under the name of Bitcoin's dataset, locked as the history job does it at `at`. */
async function bitcoinAt(at: number) {
  const id = DATASETS.find(({ series }) => series === "KXBTC15M")?.id ?? ""
  const tools = testTools()
  tools.clock.now = at
  const first = Date.UTC(2026, 10, 20)
  const lockedFrom = lockedFromAt(at)
  const days = Math.floor((at - first) / DAY)
  const { shards } = await publishSample(
    tools.store,
    marketsOn(first, days, 24),
    lockedFrom,
    id
  )
  const shut = shards.filter(({ to }) => to > lockedFrom)
  const read = vi.spyOn(tools.store, "read")
  const run = (input: Record<string, unknown>) =>
    invoke(
      "backtest_run",
      { dataset: id, rule: RULE, ...input },
      { viewer: OWNER, tools, via: "cli", conversation: null }
    )
  const loadedOf = (some: typeof shards) =>
    read.mock.calls.filter(([name]) =>
      some.some((one) => name.includes(one.name))
    )
  return {
    ...{ tools, run, shut },
    /** The locked days that somebody loaded. */
    loaded: () => loadedOf(shut),
    /** The days of the sealed weeks that somebody loaded, locked or not. */
    loadedSealed: () => loadedOf(shards.filter(({ to }) => to > SEALED)),
  }
}

it.each(MONDAYS)(
  "keeps Bitcoin's newest four weeks shut both ways on $on, with the seal $seal: $open is open, $shut are not",
  async ({ at, open: openDay, shut: shutDays, result }) => {
    seal.result = result
    const { tools, run, shut, loaded, loadedSealed } = await bitcoinAt(at)
    const backtest = ofThePage(tools)
    const isSealed = (day: string) =>
      result === null && Date.parse(day) >= SEALED

    for (const asked of shutDays.map((d) => ({ firstDay: d, lastDay: d }))) {
      // A program.
      const refused = (reason: string) => ({
        ok: false,
        status: 403,
        refusal: { reason },
      })
      expect(await run(asked)).toMatchObject(
        refused(isSealed(asked.firstDay) ? "sealed" : "locked")
      )
      // Without a first day it is offered the days before the sealed ones, when those are open.
      const { lastDay } = asked
      expect(await run({ lastDay })).toMatchObject(
        result === null && lockedFromAt(at) >= SEALED
          ? {
              ok: true,
              value: {
                value: {
                  lastDay: "2026-12-05",
                  sealedDaysLeftOut: { first: "2026-12-06", last: lastDay },
                },
              },
            }
          : refused("locked")
      )
      // A person: the page sends no request for it.
      const setup = await readSetup(backtest)
      const [dataset] = setup.datasets
      const form = dataset && settingsFor(dataset, setup.rules)
      if (!dataset || !form) throw new Error("There is nothing to test on.")
      expect(
        openRequest({ ...form, draft: RULE, ...asked }, dataset)
      ).toMatchObject({ ok: false })
      // And a page that asks the service all the same, with a worker that was handed the day.
      const open = openRequest({ ...form, draft: RULE }, dataset)
      if (!open.ok) throw new Error(open.problem.text)
      const from = Date.parse(asked.firstDay)
      expect(
        await startRun(backtest, { ...open.request, from, to: from + DAY })
      ).toMatchObject({ ok: false, refusal: { reason: "no_days" } })
      const started = await startRun(backtest, open.request)
      if (!started.ok) throw new Error(started.refusal.error)
      expect(started.value.days.every(({ locked }) => !locked)).toBe(true)
      const handed = dataset.days.filter(({ to }) => to === from + DAY)
      expect(handed).toHaveLength(1)
      const worker = await openWorker(tools)
      const ended = new Promise<FromWorker>((resolve) => {
        worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
          if (data.type === "done" || data.type === "failed") resolve(data)
        }
      })
      worker.postMessage({
        origin: ORIGIN,
        ticket: { ...started.value, days: handed },
        account: open.account,
      })
      expect(await ended).toMatchObject({
        type: "failed",
        problem: expect.stringMatching(/locked/) as string,
      })
    }

    // The day before the lock is a day like any other for a person, and for a program when it is not sealed.
    const asked = { firstDay: openDay, lastDay: openDay }
    inputs.splice(0)
    expect(await run(asked)).toMatchObject(
      isSealed(openDay)
        ? { ok: false, status: 403, refusal: { reason: "sealed" } }
        : { ok: true }
    )
    if (result === null) expect(loadedSealed()).toEqual([])
    const ofTheProgram = inputs.splice(0)
    const outcome = await onThePage(tools, asked)
    expect(outcome.ticket.days).toHaveLength(1)
    const tradesOf = (some: BacktestInput[]) =>
      some.map((input) => replayRun(input).trades)
    const ofThePerson = tradesOf(inputs)
    expect(ofThePerson).toHaveLength(1)
    expect(ofThePerson[0]?.length).toBeGreaterThan(0)
    expect(tradesOf(ofTheProgram)).toEqual(isSealed(openDay) ? [] : ofThePerson)

    expect(shut.length).toBeGreaterThan(20)
    expect(loaded()).toEqual([])
  }
)
