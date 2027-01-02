/**
 * The page's side of a run: asks the server for it, starts the worker, follows
 * its progress, and reports the end. One run at a time.
 *
 * The page stays usable all the while. A run is stopped by ending its worker:
 * the replay itself is one call that cannot be interrupted from the inside.
 *
 * After its result a worker stays on for the checks of that result, and is ended
 * when they arrive. The run itself is over by then, so the next one may start.
 *
 * A long test can go to the server instead (`startOnServer`). It goes on there when the
 * page is closed, and `open` shows what it came to. The page only asks how it stands.
 */
import type { AccountSettings, BacktestResult } from "@ktrader/core"
import type { Checks } from "@ktrader/core/sim/robust"
import type { TriesBar } from "@ktrader/core/tries"

import type {
  BacktestSetup,
  CommitAnswer,
  CommitRequest,
  DatasetView,
  EndReport,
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
import { reportOf } from "./report"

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
  setup(): Promise<Reply<BacktestSetup>>
  start(request: StartRequest): Promise<Reply<RunTicket>>
  finish(runId: string, request: FinishRequest): Promise<Reply<FinishAnswer>>
  commit(request: CommitRequest): Promise<Reply<CommitAnswer>>
  startJob(request: JobRequest): Promise<Reply<JobView>>
  readJob(runId: string): Promise<Reply<JobView>>
}

export type Progress =
  /** Nothing is running. */
  | { phase: "idle" }
  /** The server is being asked. */
  | { phase: "starting"; locked: boolean; isOnServer?: true }
  | {
      phase: "loading"
      ticket: RunTicket
      loaded: number
      total: number
      days: number
      ofDays: number
      /** The last result is worked out again with other money. */
      isRecount: boolean
    }
  | { phase: "running"; ticket: RunTicket; isRecount: boolean }
  /** The server is asked for the result of a run of its own. */
  | { phase: "opening" }
  /** The server is at it, and the page waits for the result. */
  | { phase: "on_server"; run: string; startedTs: number; endsBy: number }

export interface Outcome {
  ticket: RunTicket
  result: BacktestResult
  bar: TriesBar
  /** Why the result has no money in it, in words for the owner. */
  noMoney?: string
  /** Why the test covers fewer days than were picked, in words for the owner. */
  fewerDays?: string
  /**
   * How far the result can be trusted. "working" while its worker is still at it,
   * null when it could not be worked out. Other money changes no trade of the rule,
   * so a result with other money keeps the checks it has.
   */
  checks: Checks | "working" | null
  /** Whether the server has the result. The run was counted when it started, either way. */
  saved: "saving" | "saved" | { problem: string }
}

/** Why the last run has no result, in words for the owner. */
export interface Note {
  kind: "refused" | "failed" | "stopped" | "left" | "unopened"
  text: string
  /** The text is all there is to say: what it costs is in it, or nothing was spent. */
  isWhole?: true
  /** It was a look at the locked weeks, and that look is used up. */
  lookUsed: boolean
  /** Whether the run counts as a try. Null while the server has not answered. True when it did not confirm the end. */
  isTry: boolean | null
  /** It was the last result with other money. That run counts as before, and its result still stands. */
  isRecount?: true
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
  start(request: StartRequest, account: AccountSettings): Promise<void>
  /**
   * Replays the rule of the last result with other money. The rule and the days
   * stay the same, and so does what the rule makes on one contract, so this is no
   * new try and the server is not told. Not for a look at the locked weeks: the
   * server hands out their days once.
   */
  recount(account: AccountSettings): void
  /** Hands a run to the server and waits for its result. Does nothing while one is under way. */
  startOnServer(
    request: JobRequest["start"],
    account: AccountSettings
  ): Promise<void>
  /** Shows what a run on the server came to, or waits for it while it is at work. */
  open(runId: string): Promise<void>
  /**
   * Ends the run that is under way. It showed no result, so it is no try. A look at the locked
   * weeks is used up all the same. A run on the server goes on, and only the waiting ends.
   */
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
  /** Between two questions about a run on the server. A test brings its own. */
  wait?: (ms: number) => Promise<unknown>
}

/** How often the page asks for the result of a run on the server. */
const ASK_EVERY_MS = 3_000

const OFFLINE = "The server did not answer. Check the connection and try again."
const NO_WORKER =
  "This browser cannot run a test in the background, so the run did not start."
const BROKE_OFF = "The run broke off inside the browser. Start it again."
export const STOPPED = "Stopped before it finished."
const LEFT =
  "The server goes on with it. Its result will be under Rules tried, behind Open."
const NOT_WRITTEN = "The server could not write the result down."

/** What the page says about a run without a result: what happened, whether it counts, and whether a look is gone. */
export function noteWords({
  kind,
  text,
  lookUsed,
  isTry,
  isRecount,
  isWhole,
}: Note): string {
  if (isWhole) return text
  const words: string[] = kind === "stopped" ? [] : [text]
  if (isRecount)
    return [...words, "The result below is the one from before."].join(" ")
  if (kind !== "refused")
    words.push(
      isTry === null
        ? "It counts as a try until the server has written down that it showed no result."
        : isTry
          ? "The server did not confirm that it ended without a result, so expect it to count as a try."
          : "It showed no result, so it does not count as a try."
    )
  if (lookUsed)
    words.push(
      "This was the rule's one look at the locked weeks. It was used up when the run started."
    )
  return words.join(" ")
}

const wordsOf = (refusal: Refusal | "offline"): string =>
  refusal === "offline" ? OFFLINE : refusal.error

/** A server that said no wrote nothing down. One that gave no proper answer may have. */
const isNo = (refusal: Refusal | "offline"): boolean =>
  refusal !== "offline" && refusal.reason !== "unreachable"

/** Why a run did not start, and what it may have cost all the same. */
function startWords(refusal: Refusal | "offline", locked: boolean): string {
  const words = wordsOf(refusal)
  if (isNo(refusal)) return words
  const cost = locked
    ? "it counts as a try and the look is used up"
    : "it counts as a try"
  return `${words} The run may have been written down. If so, ${cost}.`
}

/** Why there is no result of a run on the server to show. */
function noteOn(refusal: Refusal | "offline"): Note {
  const text = wordsOf(refusal)
  const reason = refusal === "offline" ? null : refusal.reason
  const note = { text, lookUsed: false } as const
  if (reason === "no_result") return { ...note, kind: "failed", isTry: false }
  const kind = reason === "broke_off" ? "failed" : "unopened"
  return { ...note, kind, isTry: null, isWhole: true }
}

const LEFT_NOTE: Note = {
  kind: "left",
  text: LEFT,
  lookUsed: false,
  isTry: true,
  isWhole: true,
}

export function createBench({
  setup,
  api,
  createWorker,
  origin,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: BenchOptions): Bench {
  const listeners = new Set<() => void>()
  let state: BenchState = {
    setup,
    progress: { phase: "idle" },
    outcome: null,
    note: null,
  }
  let worker: WorkerLike | null = null
  /** The worker of the last result, while it is still at the checks of that result. */
  let checker: WorkerLike | null = null
  /** The note of a run that was stopped while the server was being asked, and which run that was. */
  let early: { run: number; note: Note } | null = null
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

  /** Asks again for what there is to test on, with the runs so far. What the page has stays when that fails. */
  async function refresh(): Promise<void> {
    const reply = await api.setup()
    if (reply.ok && reply.value.datasets.length > 0) set({ setup: reply.value })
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
    else {
      // The server wrote the run down when it started. It counts until the server hears of the end.
      const known = state.setup.datasets.find(
        ({ info }) => info.id === ticket.dataset.id
      )
      if (known && known.tries < ticket.tried)
        setDataset({ ...known, tries: ticket.tried })
    }
    return reply
  }

  /** Adds to a note whether its run counts. Does nothing once another note or run has taken its place. */
  function setIsTry(note: Note, isTry: boolean): void {
    if (state.note === note) set({ note: { ...note, isTry } })
  }

  /** Tells the server that a run ended before it showed a result. Only its yes takes the run out of the tries. */
  async function reportNoResult(
    ticket: RunTicket,
    problem: string,
    note: Note | null
  ): Promise<void> {
    const reply = await report(ticket, { kind: "problem", problem })
    if (note) setIsTry(note, !reply.ok)
  }

  /** A run that ends without a result. */
  function giveUp(ticket: RunTicket, kind: Note["kind"], text: string): void {
    const { progress } = state
    endWorker()
    if ("isRecount" in progress && progress.isRecount)
      return set({
        progress: { phase: "idle" },
        note: { kind, text, lookUsed: false, isTry: true, isRecount: true },
      })
    const note: Note = {
      kind,
      text,
      lookUsed: ticket.run.locked,
      isTry: null,
    }
    set({ progress: { phase: "idle" }, note })
    void reportNoResult(ticket, text, note)
  }

  async function save(outcome: Outcome): Promise<void> {
    const { ticket, result } = outcome
    const reply = await report(ticket, reportOf(result))
    // Another run may have finished since. Its result is not this one's to mark.
    if (state.outcome?.ticket.run.id !== ticket.run.id) return
    set({
      outcome: {
        ...state.outcome,
        saved: reply.ok ? "saved" : { problem: wordsOf(reply.refusal) },
      },
    })
  }

  /**
   * The last word of a worker that stayed on after its result: the checks, or null
   * in their place. Only the worker of the last result is heard.
   */
  function endChecks(from: WorkerLike, checks: Checks | null): void {
    from.terminate()
    if (checker !== from) return
    checker = null
    const { outcome } = state
    if (outcome?.checks === "working") set({ outcome: { ...outcome, checks } })
  }

  function receive(
    from: WorkerLike,
    ticket: RunTicket,
    message: FromWorker
  ): void {
    if (message.type === "checks") return endChecks(from, message.checks)
    const { progress } = state
    const isCurrent =
      (progress.phase === "loading" || progress.phase === "running") &&
      progress.ticket.run.id === message.runId
    if (!isCurrent) return
    const { isRecount } = progress
    switch (message.type) {
      case "loading": {
        const { loaded, total, days, ofDays } = message
        return set({
          progress: {
            phase: "loading",
            ticket,
            loaded,
            total,
            days,
            ofDays,
            isRecount,
          },
        })
      }
      case "running":
        return set({ progress: { phase: "running", ticket, isRecount } })
      case "failed":
        return giveUp(ticket, "failed", message.problem)
      case "done": {
        const { result, bar, noMoney, fewerDays } = message
        const before = state.outcome
        // The server has this run already, or is being told about it.
        if (isRecount && before) {
          // The trades are those of before, and so are their checks.
          endWorker()
          return set({
            progress: { phase: "idle" },
            outcome: { ...before, result, bar, noMoney, fewerDays },
            note: null,
          })
        }
        // The worker stays on for the checks. It is no longer the worker of a run,
        // and the checks of the result before this one are no longer asked for.
        checker?.terminate()
        checker = worker
        worker = null
        const outcome: Outcome = {
          ticket,
          result,
          bar,
          noMoney,
          fewerDays,
          checks: "working",
          saved: "saving",
        }
        set({ progress: { phase: "idle" }, outcome, note: null })
        void save(outcome)
      }
    }
  }

  /** Starts a worker on a run that the server has said yes to. */
  function launch(
    ticket: RunTicket,
    account: AccountSettings,
    isRecount: boolean
  ): void {
    set({
      progress: {
        phase: "loading",
        ticket,
        loaded: 0,
        total: ticket.days.reduce((sum, day) => sum + day.bytes, 0),
        days: 0,
        ofDays: ticket.days.length,
        isRecount,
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
      receive(started, ticket, data)
    started.onerror = () => {
      if (worker === started) return giveUp(ticket, "failed", BROKE_OFF)
      // It broke after its result, at the checks. The result stands without them.
      endChecks(started, null)
    }
    const message: ToWorker = {
      type: "run",
      origin: origin(),
      ticket,
      account,
    }
    started.postMessage(message)
  }

  /** The result of a run on the server, in the place of the last one. */
  function show({ isSaved, ...page }: PageResult): void {
    checker?.terminate()
    checker = null
    set({
      progress: { phase: "idle" },
      outcome: {
        ...page,
        saved: isSaved ? "saved" : { problem: NOT_WRITTEN },
      },
      note: null,
    })
  }

  /**
   * Waits for a run on the server, from its first answer on. It ends with the result, with
   * the reason why there is none, or when the page no longer waits for it: `mine` is the
   * number of this question among all that were asked.
   */
  async function follow(first: JobView, mine: number): Promise<void> {
    let view = first
    while (view.state === "running") {
      const { run, startedTs, endsBy } = view
      set({ progress: { phase: "on_server", run, startedTs, endsBy } })
      await wait(ASK_EVERY_MS)
      if (mine !== asked) return
      const reply = await api.readJob(run)
      if (mine !== asked) return
      if (reply.ok) view = reply.value
      else if (isNo(reply.refusal)) {
        set({ progress: { phase: "idle" }, note: noteOn(reply.refusal) })
        return refresh()
      }
      // A question that got no answer is asked again: the run does not depend on it.
    }
    show(view.page)
    return refresh()
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async start(request, account) {
      if (phase() !== "idle") return
      const mine = ++asked
      set({
        progress: { phase: "starting", locked: request.locked },
        note: null,
      })
      const reply = await api.start(request)
      const isStopped = mine !== asked || phase() !== "starting"
      let note = early?.run === mine ? early.note : null
      if (!reply.ok) {
        const { refusal } = reply
        const refused: Note = {
          kind: "refused",
          text: startWords(refusal, request.locked),
          lookUsed: false,
          isTry: null,
        }
        if (!isStopped) set({ progress: { phase: "idle" }, note: refused })
        else if (isNo(refusal)) {
          if (note) setIsTry(note, false)
        } else if (request.locked) set({ note: refused })
        return
      }
      const ticket = reply.value
      // Stopped while the server was being asked: the run is in its record already.
      if (isStopped) {
        if (ticket.run.locked) {
          note = {
            kind: "stopped",
            text: STOPPED,
            lookUsed: true,
            isTry: null,
          }
          set({ note })
        }
        void reportNoResult(ticket, STOPPED, note)
        return
      }
      launch(ticket, account, false)
    },

    async startOnServer(request, account) {
      if (phase() !== "idle") return
      const mine = ++asked
      set({
        progress: { phase: "starting", locked: false, isOnServer: true },
        note: null,
      })
      const reply = await api.startJob({ start: request, account })
      if (reply.ok) {
        void refresh()
        if (mine === asked) await follow(reply.value, mine)
        return
      }
      const note: Note = {
        kind: "refused",
        text: startWords(reply.refusal, false),
        lookUsed: false,
        isTry: null,
      }
      if (mine === asked) set({ progress: { phase: "idle" }, note })
      // The page left the run before the server had said no to it.
      else if (state.note === LEFT_NOTE) set({ note })
    },

    async open(runId) {
      if (phase() !== "idle") return
      const mine = ++asked
      set({ progress: { phase: "opening" }, note: null })
      const reply = await api.readJob(runId)
      if (mine !== asked) return
      if (reply.ok) return follow(reply.value, mine)
      set({ progress: { phase: "idle" }, note: noteOn(reply.refusal) })
    },

    recount(account) {
      const { outcome } = state
      if (phase() !== "idle" || !outcome || outcome.ticket.run.locked) return
      set({ note: null })
      launch(outcome.ticket, account, true)
    },

    stop() {
      const { progress } = state
      if (progress.phase === "idle") return
      if (progress.phase === "opening" || progress.phase === "on_server") {
        asked += 1
        const note = progress.phase === "on_server" ? LEFT_NOTE : null
        return set({ progress: { phase: "idle" }, note })
      }
      if (progress.phase === "starting" && progress.isOnServer) {
        asked += 1
        return set({ progress: { phase: "idle" }, note: LEFT_NOTE })
      }
      if (progress.phase === "starting") {
        // The answer is on its way. `start` deals with it when it comes.
        const note: Note | null = progress.locked
          ? null
          : { kind: "stopped", text: STOPPED, lookUsed: false, isTry: null }
        early = note && { run: asked, note }
        asked += 1
        return set({ progress: { phase: "idle" }, note })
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
