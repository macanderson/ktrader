"use client"

/**
 * Live data for the pages. A component draws itself again only when the part it
 * asked for has changed. The worker behind it starts with the first component
 * that uses one of these.
 *
 * With `?practice` in the address everything runs on made-up prices, without a
 * server or a network. The desk's `feeds` then say so.
 */
import type { Alert, Desk, ParentOrder } from "@ktrader/core"
import * as React from "react"
import { leaveForSignIn } from "../owner/leave"
import { alertsOf, deskOf, ordersOf, problemOf, sourceOf } from "./live"
import type { Live, LiveSource } from "./live"
import { browserBanner, createChime, createNotifier } from "./notify"
import { createSettingsStore, DEFAULT_SETTINGS } from "./settings"
import type { Settings } from "./settings"
import { createLiveStore, createReader } from "./store"
import type { Problem } from "./store"

export { fixedSource } from "./live"
export type { Live, LiveSource } from "./live"
export { notificationAccess } from "./notify"
export type { Settings } from "./settings"
export type { Problem } from "./store"

/** This file also runs on the server, where there is no window and nothing below is ever used. */
const browser = typeof window === "undefined" ? null : window

const settings = createSettingsStore(findStorage(), browser)
const chime = createChime()
const store = createLiveStore({
  createWorker: () =>
    new Worker(new URL("../../worker/live.worker.ts", import.meta.url), {
      type: "module",
    }),
  settings,
  page: () => window,
  onSignedOut: () => leaveForSignIn(),
  onAlerts: createNotifier({
    settings,
    chime,
    banner: browserBanner,
    isWatched: () => document.hasFocus(),
  }),
})

// After a reload the sound may still be on, but the browser waits for a click or a key before it plays any.
for (const gesture of ["click", "keydown"])
  browser?.addEventListener(
    gesture,
    () => {
      if (settings.get().sound) void chime.wake()
    },
    { capture: true }
  )

function findStorage(): Storage | null {
  try {
    return browser?.localStorage ?? null
  } catch {
    // Some privacy settings forbid even looking.
    return null
  }
}

/** What the worker sees. Every page reads this one unless a sample puts its own picture in its place. */
export const liveSource: LiveSource = sourceOf(store)

/** Where the hooks below read from. `LiveProvider` sets it. */
export const LiveSourceContext = React.createContext(liveSource)

/**
 * Everything at once. Whoever uses this is drawn again with every update, a few
 * times a second. The hooks below ask for less and are drawn again less often.
 */
export function useLive(): Live {
  const { subscribe, get, getServer } = React.useContext(LiveSourceContext)
  return React.useSyncExternalStore(subscribe, get, getServer)
}

/** Whether live data is off, on its way or here. */
export function useLiveState(): Live["state"] {
  const { subscribe, get, getServer } = React.useContext(LiveSourceContext)
  return React.useSyncExternalStore(
    subscribe,
    () => get().state,
    () => getServer().state
  )
}

/** Why live data is off. Null while it is not. */
export function useProblem(): Problem | null {
  const { subscribe, get, getServer } = React.useContext(LiveSourceContext)
  return React.useSyncExternalStore(
    subscribe,
    () => problemOf(get()),
    () => problemOf(getServer())
  )
}

/**
 * One part of the desk, for example `useDesk((desk) => desk.current?.score)`.
 * Null while there is no desk. As long as nothing in that part changes it is the
 * very same object, so what is built from it can stay as it is.
 */
export function useDesk<T>(select: (desk: Desk) => T): T | null {
  const { subscribe, get, getServer } = React.useContext(LiveSourceContext)
  const [read, readServer] = React.useMemo(
    () => [
      createReader(() => deskOf(get()), select),
      createReader(() => deskOf(getServer()), select),
    ],
    [get, getServer, select]
  )
  return React.useSyncExternalStore(subscribe, read, readServer)
}

/** What happened lately, newest first. At most 200. */
export function useAlerts(): readonly Alert[] {
  const { subscribe, get, getServer } = React.useContext(LiveSourceContext)
  return React.useSyncExternalStore(
    subscribe,
    () => alertsOf(get()),
    () => alertsOf(getServer())
  )
}

/** Finished orders on the 15-minute and hourly contracts, newest first. */
export function useOrders(): readonly ParentOrder[] {
  const { subscribe, get, getServer } = React.useContext(LiveSourceContext)
  return React.useSyncExternalStore(
    subscribe,
    () => ordersOf(get()),
    () => ordersOf(getServer())
  )
}

/**
 * The owner's choices and how to change them. Turning on sound or notifications
 * must happen in a click: the browser then allows them, or asks. When the answer
 * is no, `notifications` turns itself off again.
 */
export function useSettings(): [Settings, (change: Partial<Settings>) => void] {
  const current = React.useSyncExternalStore(
    settings.subscribe,
    settings.get,
    () => DEFAULT_SETTINGS
  )
  return [current, settings.change]
}
