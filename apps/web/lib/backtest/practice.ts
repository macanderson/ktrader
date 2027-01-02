/**
 * The Backtest page without a server: `/backtest?practice`. Everything on it works,
 * on made-up contracts that stay in this browser. The rule, the replay and the money
 * are the real ones, so a change to the page can be tried here.
 */
import { packBars } from "@ktrader/db/bars"

import type {
  BacktestSetup,
  DatasetView,
  DayView,
  FinishAnswer,
  FinishRequest,
  JobRequest,
  JobView,
  PageResult,
  RunTicket,
  RunView,
  StartRequest,
} from "./api"
import { dayOf } from "./draft"
import { DAY, MINUTE, madeUpDays } from "./made-up"
import { reportOf } from "./report"
import { runTicket } from "./run"
import type { BenchOptions, Reply, WorkerLike } from "./store"

/** Monday, 7 September 2026, in UTC. */
const FIRST_DAY = Date.UTC(2026, 8, 7)
const DAYS = 70
const PER_DAY = 32
const ID = "practice-15m"
/** As long as a function of the server may run. */
const JOB_MS = 800_000

export interface Practice {
  setup: BacktestSetup
  tools: Pick<BenchOptions, "api" | "createWorker">
}

/** @param now The time of a run, for the list of runs. */
export function createPractice(now: () => number): Practice {
  const days = madeUpDays({
    firstDay: FIRST_DAY,
    days: DAYS,
    perDay: PER_DAY,
    // Enough to make money over the whole run, and to lose some of it on the way.
    knowing: 0.05,
  })
  const packed = new Map<string, Uint8Array>()
  const views = days.map((markets, at): DayView => {
    const bytes = packBars(markets)
    const from = FIRST_DAY + at * DAY
    const name = `practice-${at}.bin`
    packed.set(name, bytes)
    return {
      name,
      day: dayOf(from),
      from: markets[0]?.openTs ?? from,
      to: from + DAY,
      markets: markets.length,
      bytes: bytes.length,
      locked: false,
      missingEvents: 0,
    }
  })
  const to = FIRST_DAY + DAYS * DAY
  let runs: RunView[] = []
  const dataset = (): DatasetView => ({
    info: {
      id: ID,
      title: "Made-up contracts for practice",
      kind: "updown",
      stepMs: MINUTE,
      markets: DAYS * PER_DAY,
      from: FIRST_DAY,
      to,
      lockedFrom: to,
      version: "practice",
      bytes: views.reduce((sum, { bytes }) => sum + bytes, 0),
      source: "Made up in this browser. No number came from a market.",
    },
    days: views,
    emptyDays: [],
    opensTs: null,
    through: null,
    tries: runs.length,
    runs,
    tested: [],
    looks: [],
    damaged: false,
  })

  async function loadDay({ name }: DayView): Promise<Uint8Array> {
    // One turn of the page between two days, so that its progress shows.
    await new Promise((resolve) => setTimeout(resolve))
    const bytes = packed.get(name)
    if (!bytes) throw new Error("This day is not part of the practice.")
    return bytes
  }

  const createWorker = (): WorkerLike => {
    let isRunning = true
    const worker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage({ ticket, account }) {
        void runTicket(ticket, account, {
          loadDay,
          post(data) {
            if (isRunning)
              worker.onmessage?.call(
                worker as Worker,
                { data } as MessageEvent<typeof data>
              )
          },
          checks: true,
        })
      },
      terminate() {
        isRunning = false
      },
    }
    return worker
  }

  /** Counts a run. The server of the page would do the same. */
  function start(
    request: StartRequest,
    onServer?: true
  ): Promise<Reply<RunTicket>> {
    if (request.locked)
      return Promise.resolve({
        ok: false,
        refusal: {
          reason: "nothing_locked",
          error: "No week is locked in the practice.",
        },
      })
    const { rule, reaction, from } = request
    const run: RunView = {
      id: `practice-${runs.length + 1}`,
      ts: now(),
      datasetVersion: "practice",
      ruleHash: "practice",
      rule,
      reaction,
      locked: false,
      from,
      to: request.to,
      missing: { events: 0, days: [], uncountedDays: 0 },
      ...(onServer && { onServer }),
      end: null,
    }
    runs = [run, ...runs]
    return Promise.resolve({
      ok: true,
      value: {
        run,
        tried: runs.length,
        dataset: {
          id: ID,
          title: dataset().info.title,
          version: "practice",
          lockedFrom: to,
          from: FIRST_DAY,
          to,
        },
        days: views.filter((day) => day.to > from && day.to <= request.to),
      },
    })
  }

  function finish(
    runId: string,
    { end }: Pick<FinishRequest, "end">
  ): Promise<Reply<FinishAnswer>> {
    runs =
      end.kind === "problem"
        ? runs.filter(({ id }) => id !== runId)
        : runs.map((run) =>
            run.id === runId ? { ...run, end: { ...end, ts: now() } } : run
          )
    return Promise.resolve({ ok: true, value: { dataset: dataset() } })
  }

  const setup = (): BacktestSetup => ({
    missing: [],
    problems: [],
    datasets: [dataset()],
    rules: [],
    gone: [],
  })

  /** The runs that a server would do. Here this page does them, so they end with it. */
  const jobs = new Map<string, Reply<JobView>>()
  async function startJob({
    start: request,
    account,
  }: JobRequest): Promise<Reply<JobView>> {
    const started = await start(request, true)
    if (!started.ok) return started
    const ticket = started.value
    const { id, ts } = ticket.run
    const view: JobView = {
      state: "running",
      run: id,
      startedTs: ts,
      endsBy: ts + JOB_MS,
    }
    jobs.set(id, { ok: true, value: view })
    let page: PageResult | null = null
    void runTicket(ticket, account, {
      loadDay,
      async post(message) {
        if (message.type === "done") {
          const { result, bar, noMoney, fewerDays } = message
          const money = { noMoney, fewerDays }
          page = { ticket, result, bar, ...money, checks: null, isSaved: true }
          await finish(id, { end: reportOf(result) })
        }
        if (message.type === "checks" && page)
          jobs.set(id, {
            ok: true,
            value: {
              state: "done",
              page: { ...page, checks: message.checks },
            },
          })
        if (message.type === "failed") {
          const { problem } = message
          await finish(id, { end: { kind: "problem", problem } })
          jobs.set(id, {
            ok: false,
            refusal: { reason: "no_result", error: problem },
          })
        }
      },
      checks: true,
    })
    return { ok: true, value: view }
  }

  return {
    setup: setup(),
    tools: {
      createWorker,
      api: {
        setup: () => Promise.resolve({ ok: true, value: setup() }),
        start: (request) => start(request),
        finish,
        startJob,
        readJob(run) {
          return Promise.resolve(
            jobs.get(run) ?? {
              ok: false,
              refusal: {
                reason: "no_run",
                error: "The practice has no such test.",
              },
            }
          )
        },
        commit: () =>
          Promise.resolve({
            ok: false,
            refusal: {
              reason: "no_database",
              error: "Nothing is saved in the practice.",
            },
          }),
      },
    },
  }
}
