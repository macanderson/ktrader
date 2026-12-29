/**
 * The page's copy of what the worker sees. The worker starts with the first
 * component that wants to know and stops soon after the last one has gone.
 */
import type { Alert, Desk, ParentOrder, Rule } from "@ktrader/core"
import type { TurnReading } from "@ktrader/core/sim/turn-reading"
import type { ToWorker, Update } from "./messages"
import type { SettingsStore } from "./settings"
import { share } from "./share"

/** Moving from one page to the next must not restart the worker. */
const LINGER_MS = 5_000
/** Pause before a worker that broke is replaced. It doubles with every one that breaks in a row. */
const REPAIR_MS = 5_000
const LONGEST_REPAIR_MS = 60_000
/** One broken worker can be bad luck. From the second in a row on, the page says so. */
const FAILURES_TOLD = 2
const ALERTS_KEPT = 200
const ORDERS_KEPT = 3_000
/** Of these the newest are kept whatever their size. Beyond them only larger orders are. */
const SMALL_ORDERS_KEPT = 2_000

/** The part of a Worker used here. */
export type WorkerLike = Pick<
  Worker,
  "onmessage" | "onerror" | "postMessage" | "terminate"
>

export interface StoreOptions {
  createWorker(): WorkerLike
  settings: Pick<SettingsStore, "get" | "subscribe">
  /** The page itself: where it is and whether anyone can see it. Asked for once there is a browser. */
  page(): PageLike
  /** Told about new alerts at once, before anything is drawn. */
  onAlerts?(alerts: readonly Alert[]): void
  /** Told when the server says that the owner's session has ended. The worker is stopped by then. */
  onSignedOut?(): void
}

export interface PageLike {
  readonly location: Pick<Location, "origin" | "search">
  readonly document: Pick<
    Document,
    "visibilityState" | "addEventListener" | "removeEventListener"
  >
}

/** Why no prices can come. */
export type Problem =
  /** This browser cannot start a worker at all. */
  | "unsupported"
  /** The worker broke, and so did the one that replaced it. A new one is tried now and then. */
  | "broken"

export interface LiveState {
  /** Null until the worker has sent the first one. */
  desk: Desk | null
  /** Newest first. */
  alerts: readonly Alert[]
  /** Newest first. */
  orders: readonly ParentOrder[]
  /** What the rule that is followed would do right now. Null when none is, or when it has nothing to say. */
  call: TurnReading | null
  /** Null while the worker runs or is on its way. */
  problem: Problem | null
}

export interface LiveStore {
  get(): LiveState
  subscribe(listener: () => void): () => void
  /** Asks what this rule makes of the current 15-minute contract, from now on. Null to stop asking. */
  follow(rule: Rule | null): void
}

export const NOTHING_YET: LiveState = {
  desk: null,
  alerts: [],
  orders: [],
  call: null,
  problem: null,
}

export function createLiveStore({
  createWorker,
  settings,
  page,
  onAlerts,
  onSignedOut,
}: StoreOptions): LiveStore {
  const listeners = new Set<() => void>()
  let state = NOTHING_YET
  let worker: WorkerLike | null = null
  let stopListening = (): void => undefined
  /** Stops the worker once everybody has gone, or starts a new one after one broke. */
  let timer: ReturnType<typeof setTimeout> | undefined
  let isRepairing = false
  /** Workers that broke in a row, with no desk in between. */
  let failures = 0
  /** Decided by the address the first time and never again, so real and made-up prices do not mix. */
  let practice: boolean | null = null
  /** Kept here as well, so that a worker that replaces a broken one hears of it. */
  let followed: Rule | null = null

  function start(): void {
    isRepairing = false
    const { location, document } = page()
    const isVisible = (): boolean => document.visibilityState === "visible"
    let started: WorkerLike
    try {
      started = createWorker()
    } catch {
      // Asking again would get the same answer, so this is the last try.
      return set({ ...state, desk: null, problem: "unsupported" })
    }
    const tell = (message: ToWorker): void => started.postMessage(message)
    worker = started
    started.onmessage = ({ data }: MessageEvent<Update>) => receive(data)
    started.onerror = () => {
      stop()
      failures += 1
      if (failures >= FAILURES_TOLD && state.problem === null)
        set({ ...state, problem: "broken" })
      isRepairing = true
      timer = setTimeout(
        start,
        Math.min(REPAIR_MS * 2 ** (failures - 1), LONGEST_REPAIR_MS)
      )
    }
    practice ??= new URLSearchParams(location.search).has("practice")
    tell({
      type: "start",
      origin: location.origin,
      practice,
      settings: settings.get(),
      visible: isVisible(),
    })
    if (followed) tell({ type: "follow", rule: followed })
    const onVisibility = (): void =>
      tell({ type: "visible", visible: isVisible() })
    document.addEventListener("visibilitychange", onVisibility)
    const forgetSettings = settings.subscribe(() =>
      tell({ type: "settings", settings: settings.get() })
    )
    stopListening = () => {
      document.removeEventListener("visibilitychange", onVisibility)
      forgetSettings()
    }
  }

  function stop(): void {
    stopListening()
    worker?.terminate()
    worker = null
    // Prices that nobody keeps up to date must not look like today's.
    if (state.desk) set({ ...state, desk: null, call: null })
  }

  /** Nobody is left to wait for anything. Whoever comes next starts from the beginning. */
  function rest(): void {
    stop()
    failures = 0
    if (state.problem === "broken") set({ ...state, problem: null })
  }

  function receive({
    desk,
    alerts = [],
    orders = [],
    call,
    signedOut,
  }: Update): void {
    if (signedOut) {
      // Asking again gets the same answer until the owner has signed in.
      stop()
      onSignedOut?.()
      return
    }
    const known = new Set(state.alerts.map(({ id }) => id))
    const news = alerts.filter(({ id }) => !known.has(id))
    if (news.length > 0) onAlerts?.(news)
    if (desk) failures = 0
    set({
      problem: desk ? null : state.problem,
      desk: desk ? share(state.desk, desk) : state.desk,
      alerts:
        news.length > 0
          ? newestFirst([...news, ...state.alerts]).slice(0, ALERTS_KEPT)
          : state.alerts,
      orders: orders.length > 0 ? merge(state.orders, orders) : state.orders,
      // One that was on its way when nobody wanted it any more is not kept.
      call: followed && call !== undefined ? call : state.call,
    })
  }

  function set(next: LiveState): void {
    state = next
    for (const listener of listeners) listener()
  }

  return {
    get: () => state,
    follow(rule) {
      followed = rule
      worker?.postMessage({ type: "follow", rule })
      if (rule === null && state.call) set({ ...state, call: null })
    },
    subscribe(listener) {
      listeners.add(listener)
      // One more reader is no reason to cut the pause after a broken worker short.
      if (!isRepairing) {
        clearTimeout(timer)
        if (!worker && state.problem !== "unsupported") start()
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        clearTimeout(timer)
        isRepairing = false
        timer = setTimeout(rest, LINGER_MS)
      }
    },
  }
}

/**
 * Reads one part of the desk. As long as nothing in that part changes, it
 * returns the very same object, and so a component knows that it can stay as it is.
 */
export function createReader<T>(
  /** The newest desk, or null while there is none. */
  latest: () => Desk | null,
  select: (desk: Desk) => T
): () => T | null {
  let seen: Desk | null = null
  let part: T | null = null
  return () => {
    const desk = latest()
    if (desk !== seen) {
      part = desk && share(part, select(desk))
      seen = desk
    }
    return part
  }
}

/**
 * Hands out a new desk only every `everyMs`, for numbers that would be hard to
 * read if they changed several times a second. The first desk counts at once, and
 * so does one with another 15-minute contract on it or none at all.
 */
export function createHeld(
  latest: () => Desk | null,
  everyMs: number
): () => Desk | null {
  let held: Desk | null = null
  let since = 0
  return () => {
    const desk = latest()
    if (desk === held) return held
    const now = performance.now()
    const isOther =
      desk?.current?.spec.ticker !== held?.current?.spec.ticker ||
      desk === null ||
      held === null
    if (isOther || now - since >= everyMs) {
      held = desk
      since = now
    }
    return held
  }
}

const newestFirst = <T extends { ts: number }>(rows: T[]): T[] =>
  rows.sort((a, b) => b.ts - a.ts)

/** An order that has grown since replaces its smaller self. */
function merge(
  before: readonly ParentOrder[],
  arrived: readonly ParentOrder[]
): readonly ParentOrder[] {
  const ids = new Set(arrived.map(({ id }) => id))
  const all = newestFirst([
    ...arrived,
    ...before.filter(({ id }) => !ids.has(id)),
  ])
  return all
    .filter(({ tier }, i) => i < SMALL_ORDERS_KEPT || tier !== "retail")
    .slice(0, ORDERS_KEPT)
}
