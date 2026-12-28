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
import { browserBanner, createChime, createNotifier } from "./notify"
import { createSettingsStore, DEFAULT_SETTINGS } from "./settings"
import type { Settings } from "./settings"
import { createLiveStore, createReader, NOTHING_YET } from "./store"

export { notificationAccess } from "./notify"
export type { Settings } from "./settings"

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

/**
 * One part of the desk, for example `useDesk((desk) => desk.current?.score)`.
 * Null until the first desk is there, and while the worker is not running.
 */
export function useDesk<T>(select: (desk: Desk) => T): T | null {
  const read = React.useMemo(() => createReader(store, select), [select])
  return React.useSyncExternalStore(store.subscribe, read, () => null)
}

/** What happened lately, newest first. At most 200. */
export const useAlerts = (): readonly Alert[] =>
  React.useSyncExternalStore(
    store.subscribe,
    () => store.get().alerts,
    () => NOTHING_YET.alerts
  )

/** Finished orders on the 15-minute and hourly contracts, newest first. */
export const useOrders = (): readonly ParentOrder[] =>
  React.useSyncExternalStore(
    store.subscribe,
    () => store.get().orders,
    () => NOTHING_YET.orders
  )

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
