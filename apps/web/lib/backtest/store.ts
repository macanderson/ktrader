/**
 * The page's side of a run: asks the server for it, starts the worker, follows
 * its progress, and reports the end. One run at a time.
 *
 * The page stays usable all the while. A run is stopped by ending its worker:
 * the replay itself is one call that cannot be interrupted from the inside.
 */
import type { BacktestResult } from "@ktrader/core"
import type { TriesBar } from "@ktrader/core/tries"

import type {
  BacktestSetup,
  CommitAnswer,
  CommitRequest,
  DatasetView,
  EndReport,
  FinishAnswer,
  FinishRequest,
  Refusal,
  RunTicket,
  StartRequest,
} from "./api"
import type { FromWorker, ToWorker } from "./messages"

/** The part of a Worker used here. */
export type WorkerLike = Pick<
  Worker,
  "onmessage" | "onerror" | "postMessage" | "terminate"
>

/** The server's answer, or its no. `offline` when it did not answer at all. */
export type Reply<T> =
  { ok: true; value: T } | { ok: false; refusal: Refusal | "offline" }

/** The server, as the page reaches it. None of these rejects. */
export interface BacktestApi {
  start(request: StartRequest): Promise<Reply<RunTicket>>
  finish(runId: string, request: FinishRequest): Promise<Reply<FinishAnswer>>
  commit(request: CommitRequest): Promise<Reply<CommitAnswer>>
}

export type Progress =
  /** Nothing is running. */
  | { phase: "idle" }
  /** The server is being asked. */
  | { phase: "starting"; locked: boolean }
  | {
      phase: "loading"
      ticket: RunTicket
      loaded: number
      total: number
      days: number
      ofDays: number
    }
  | { phase: "running"; ticket: RunTicket }

export interface Outcome {
  ticket: RunTicket
  result: BacktestResult
  bar: TriesBar
  /** Whether the server has the result. The run was counted when it started, either way. */
  saved: "saving" | "saved" | { problem: string }
}

/** Why the last run has no result, in words for the owner. */
export interface Note {
  kind: "refused" | "failed" | "stopped"
  text: string
  /** It was a look at the locked weeks, and that look is used up. */
  lookUsed: boolean
  /** Whether the run counts as a try. Null while nobody knows: the server has not said that it wrote down the end. */
  isTry: boolean | null
}

export interface BenchState {
  setup: BacktestSetup
  progress: Progress
  /** The last run that finished. It stays while the next one runs. */
  outcome: Outcome | null
  note: Note | null
}

export interface Bench {
  get(): BenchState
  subscribe(listener: () => void): () => void
  /** Asks the server for a run and starts it. Does nothing while one is under way. */
  start(request: StartRequest): Promise<void>
  /** Ends the run that is under way. It still counts when it was a look at the locked weeks. */
  stop(): void
  /** Sends the last result again after the server did not take it. */
  saveAgain(): Promise<void>
  /** Saves a rule and calls it final. Answers with what went wrong, or null. */
  commit(request: CommitRequest): Promise<string | null>
}

export interface BenchOptions {
  setup: BacktestSetup
  api: BacktestApi
  createWorker(): WorkerLike
  /** Address of the server, for the worker. */
  origin(): string
}

const OFFLINE = "The server did not answer. Check the connection and try again."
const NO_WORKER =
  "This browser cannot run a test in the background, so the run did not start."
const BROKE_OFF = "The run broke off inside the browser. Start it again."
export const STOPPED = "Stopped before it finished."

const wordsOf = (refusal: Refusal | "offline"): string =>
  refusal === "offline" ? OFFLINE : refusal.error

export function createBench({
  setup,
  api,
  createWorker,
  origin,
}: BenchOptions): Bench {
  const listeners = new Set<() => void>()
  let state: BenchState = {
    setup,
    progress: { phase: "idle" },
    outcome: null,
    note: null,
  }
  let worker: WorkerLike | null = null
  /** Counts the runs asked for, so that an answer for an earlier one is known as such. */
  let asked = 0

  /** Asked each time: the phase changes while an answer is awaited. */
  const phase = (): Progress["phase"] => state.progress.phase

  function set(changes: Partial<BenchState>): void {
    state = { ...state, ...changes }
    for (const listener of listeners) listener()
  }

  function setDataset(dataset: DatasetView): void {
    set({
      setup: {
        ...state.setup,
        datasets: state.setup.datasets.map((one) =>
          one.info.id === dataset.info.id ? dataset : one
        ),
      },
    })
  }

  function endWorker(): void {
    worker?.terminate()
    worker = null
  }

  /** Tells the server how a run ended and takes over its record of the dataset. */
  async function report(
    ticket: RunTicket,
    end: EndReport
  ): Promise<Reply<FinishAnswer>> {
    const reply = await api.finish(ticket.run.id, {
      datasetId: ticket.dataset.id,
      end,
    })
    if (reply.ok) setDataset(reply.value.dataset)
    return reply
  }

  /** A run that ends without a result. The server is told, so that it does not count as a try. */
  function giveUp(ticket: RunTicket, kind: Note["kind"], text: string): void {
    endWorker()
    set({
      progress: { phase: "idle" },
      note: { kind, text, lookUsed: ticket.run.locked, isTry: null },
    })
    void report(ticket, { kind: "problem", problem: text })
  }

  async function save(outcome: Outcome): Promise<void> {
    const { ticket, result } = outcome
    const reply = await report(ticket, {
      kind: "result",
      stats: result.all,
      verdict: result.verdict,
    })
    // Another run may have finished since. Its result is not this one's to mark.
    if (state.outcome?.ticket.run.id !== ticket.run.id) return
    set({
      outcome: {
        ...state.outcome,
        saved: reply.ok ? "saved" : { problem: wordsOf(reply.refusal) },
      },
    })
  }

  function receive(ticket: RunTicket, message: FromWorker): void {
    const { progress } = state
    const isCurrent =
      (progress.phase === "loading" || progress.phase === "running") &&
      progress.ticket.run.id === message.runId
    if (!isCurrent) return
    switch (message.type) {
      case "loading": {
        const { loaded, total, days, ofDays } = message
        return set({
          progress: { phase: "loading", ticket, loaded, total, days, ofDays },
        })
      }
      case "running":
        return set({ progress: { phase: "running", ticket } })
      case "failed":
        return giveUp(ticket, "failed", message.problem)
      case "done": {
        endWorker()
        const outcome: Outcome = {
          ticket,
          result: message.result,
          bar: message.bar,
          saved: "saving",
        }
        set({ progress: { phase: "idle" }, outcome, note: null })
        void save(outcome)
      }
    }
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async start(request) {
      if (phase() !== "idle") return
      const mine = ++asked
      set({
        progress: { phase: "starting", locked: request.locked },
        note: null,
      })
      const reply = await api.start(request)
      const isStopped = mine !== asked || phase() !== "starting"
      if (!reply.ok) {
        if (!isStopped)
          set({
            progress: { phase: "idle" },
            note: {
              kind: "refused",
              text: wordsOf(reply.refusal),
              lookUsed: false,
              isTry: null,
            },
          })
        return
      }
      const ticket = reply.value
      // Stopped while the server was being asked: the run is in its record already.
      if (isStopped) {
        if (ticket.run.locked)
          set({
            note: {
              kind: "stopped",
              text: STOPPED,
              lookUsed: true,
              isTry: null,
            },
          })
        void report(ticket, { kind: "problem", problem: STOPPED })
        return
      }
      const total = ticket.days.reduce((sum, day) => sum + day.bytes, 0)
      set({
        progress: {
          phase: "loading",
          ticket,
          loaded: 0,
          total,
          days: 0,
          ofDays: ticket.days.length,
        },
      })
      let started: WorkerLike
      try {
        started = createWorker()
      } catch {
        return giveUp(ticket, "failed", NO_WORKER)
      }
      worker = started
      started.onmessage = ({ data }: MessageEvent<FromWorker>) =>
        receive(ticket, data)
      started.onerror = () => {
        if (worker === started) giveUp(ticket, "failed", BROKE_OFF)
      }
      const message: ToWorker = { type: "run", origin: origin(), ticket }
      started.postMessage(message)
    },

    stop() {
      const { progress } = state
      if (progress.phase === "idle") return
      if (progress.phase === "starting") {
        // The answer is on its way. `start` deals with it when it comes.
        asked += 1
        return set({
          progress: { phase: "idle" },
          note: progress.locked
            ? null
            : { kind: "stopped", text: STOPPED, lookUsed: false, isTry: null },
        })
      }
      giveUp(progress.ticket, "stopped", STOPPED)
    },

    async saveAgain() {
      const { outcome } = state
      if (!outcome || typeof outcome.saved === "string") return
      const saving: Outcome = { ...outcome, saved: "saving" }
      set({ outcome: saving })
      await save(saving)
    },

    async commit(request) {
      const reply = await api.commit(request)
      if (!reply.ok) return wordsOf(reply.refusal)
      set({ setup: { ...state.setup, rules: reply.value.rules } })
      return null
    },
  }
}
