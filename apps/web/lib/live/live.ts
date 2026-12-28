/** What a page knows about the market right now, and where it gets that from. */
import type { Alert, Desk, ParentOrder } from "@ktrader/core"
import type { LiveState, LiveStore, Problem } from "./store"

export type Live =
  /** Live data cannot run here. The page says why and shows no numbers. */
  | { state: "off"; problem: Problem }
  /** Asked for, not here yet. The page shows its layout with placeholders. */
  | { state: "connecting" }
  /** Both lists are newest first. The orders are those of every contract on the desk. */
  | {
      state: "ready"
      desk: Desk
      alerts: readonly Alert[]
      orders: readonly ParentOrder[]
    }

/** Where the pages read from: the worker on the real pages, one fixed picture in a sample. */
export interface LiveSource {
  /** The same object until something in it changes. */
  get(): Live
  /** What a page drawn on the server shows, and the browser's first pass over that page. */
  getServer(): Live
  /** Calls back after every change. Returns the way out. */
  subscribe(listener: () => void): () => void
}

const CONNECTING: Live = { state: "connecting" }
const OFF: Record<Problem, Live> = {
  unsupported: { state: "off", problem: "unsupported" },
  broken: { state: "off", problem: "broken" },
}
const NO_ALERTS: readonly Alert[] = []
const NO_ORDERS: readonly ParentOrder[] = []

/** Prices come first: a desk that is there is shown, whatever went wrong before. */
function liveOf(
  { desk, alerts, orders, problem }: LiveState,
  before: Live
): Live {
  if (!desk) return problem ? OFF[problem] : CONNECTING
  const isSame =
    before.state === "ready" &&
    before.desk === desk &&
    before.alerts === alerts &&
    before.orders === orders
  return isSame ? before : { state: "ready", desk, alerts, orders }
}

/** The worker's store, the way the pages read it. A server has no worker, so there it is always on its way. */
export function sourceOf(store: LiveStore): LiveSource {
  let seen: LiveState | null = null
  let live = CONNECTING
  return {
    get() {
      const state = store.get()
      if (state !== seen) {
        live = liveOf(state, live)
        seen = state
      }
      return live
    },
    getServer: () => CONNECTING,
    subscribe: store.subscribe,
  }
}

/** One picture that never changes, for samples and tests. */
export function fixedSource(live: Live): LiveSource {
  return {
    get: () => live,
    getServer: () => live,
    subscribe: () => () => undefined,
  }
}

export const deskOf = (live: Live): Desk | null =>
  live.state === "ready" ? live.desk : null
/** Newest first. Empty while there is no desk: what they are about is not on the page either. */
export const alertsOf = (live: Live): readonly Alert[] =>
  live.state === "ready" ? live.alerts : NO_ALERTS
export const ordersOf = (live: Live): readonly ParentOrder[] =>
  live.state === "ready" ? live.orders : NO_ORDERS
export const problemOf = (live: Live): Problem | null =>
  live.state === "off" ? live.problem : null
