/**
 * The Backtest page without a server: `/backtest?practice`. Everything on it works,
 * on made-up contracts that stay in this browser. The rule, the replay and the money
 * are the real ones, so a change to the page can be tried here.
 */
import { packBars } from "@ktrader/db/bars"

import type { BacktestSetup, DatasetView, DayView, RunView } from "./api"
import { dayOf } from "./draft"
import { DAY, MINUTE, madeUpDays } from "./made-up"
import { runTicket } from "./run"
import type { BenchOptions, WorkerLike } from "./store"

/** Monday, 7 September 2026, in UTC. */
const FIRST_DAY = Date.UTC(2026, 8, 7)
const DAYS = 70
const PER_DAY = 32
const ID = "practice-15m"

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

  const createWorker = (): WorkerLike => {
    let isRunning = true
    const worker: WorkerLike = {
      onmessage: null,
      onerror: null,
      postMessage({ ticket, account }) {
        void runTicket(ticket, account, {
          async loadDay({ name }) {
            // One turn of the page between two days, so that its progress shows.
            await new Promise((resolve) => setTimeout(resolve))
            const bytes = packed.get(name)
            if (!bytes) throw new Error("This day is not part of the practice.")
            return bytes
          },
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

  return {
    setup: {
      missing: [],
      problems: [],
      datasets: [dataset()],
      rules: [],
      gone: [],
    },
    tools: {
      createWorker,
      api: {
        start(request) {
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
              days: views.filter(
                (day) => day.to > from && day.to <= request.to
              ),
            },
          })
        },
        finish(runId, { end }) {
          runs =
            end.kind === "problem"
              ? runs.filter(({ id }) => id !== runId)
              : runs.map((run) =>
                  run.id === runId
                    ? { ...run, end: { ...end, ts: now() } }
                    : run
                )
          return Promise.resolve({ ok: true, value: { dataset: dataset() } })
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
