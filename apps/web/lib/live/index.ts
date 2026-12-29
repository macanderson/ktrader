"use client"

/**
 * Live data for the pages. A component draws itself again only when the part it
 * asked for has changed. The worker behind it starts with the first component
 * that uses one of these.
 *
 * With `?practice` in the address everything runs on made-up prices, without a
 * server or a network. The desk's `feeds` then say so.
 */
import type { Alert, Desk, ParentOrder, Rule } from "@ktrader/core"
import type { TurnReading } from "@ktrader/core/sim/turn-reading"
import * as React from "react"
import { leaveForSignIn, ownerFetch } from "../owner/leave"
import { createAccountSettings } from "../settings/account"
import type { AccountState } from "../settings/account"
import { alertsOf, callOf, deskOf, ordersOf, problemOf, sourceOf } from "./live"
import type { Live, LiveSource } from "./live"
import {
  browserBanner,
  createBuyAlert,
  createChime,
  createNotifier,
  notificationAccess,
  showBuy,
} from "./notify"
import { createSettingsStore, DEFAULT_SETTINGS } from "./settings"
import type { Settings } from "./settings"
import { createHeld, createLiveStore, createReader } from "./store"
import type { Problem } from "./store"

export { fixedSource } from "./live"
export type { Live, LiveSource } from "./live"
export type { AccountState } from "../settings/account"
export type { Settings } from "./settings"
export type { BuyNews } from "./notify"
export type { Problem } from "./store"

/** This file also runs on the server, where there is no window and nothing below is ever used. */
const browser = typeof window === "undefined" ? null : window

/**
 * Whether the prices are made up. The address decides once, when the app starts,
 * as it does for the prices in `store.ts`: links to other pages leave it out.
 */
const practice =
  browser !== null &&
  new URLSearchParams(browser.location.search).has("practice")

const settings = createSettingsStore(findStorage(), browser)
const account = createAccountSettings({
  settings,
  storage: findStorage(),
  send: ownerFetch,
  practice,
  now: () => Date.now(),
})
// What could not be saved while there was no network is saved when it is back.
browser?.addEventListener("online", () => void account.retry())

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
      const { sound, botAlerts } = settings.get()
      if (sound || botAlerts) void chime.wake()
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

/** The whole desk, as it was at most `everyMs` ago. Null while there is no desk. */
export function useHeldDesk(everyMs: number): Desk | null {
  const { subscribe, get, getServer } = React.useContext(LiveSourceContext)
  const read = React.useMemo(
    () => createHeld(() => deskOf(get()), everyMs),
    [get, everyMs]
  )
  return React.useSyncExternalStore(subscribe, read, () => deskOf(getServer()))
}

const never = () => () => undefined

/**
 * Whether everything here is made up, and so nothing may be asked of the server.
 * Null until the page runs in the browser: the server does not see the address.
 */
export const useIsPractice = (): boolean | null =>
  React.useSyncExternalStore(
    never,
    () => practice,
    () => null
  )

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
 * What this rule makes of the current 15-minute contract, a few times a second.
 * Null while nothing is known. Only one rule is followed at a time: the one of the
 * component that asked last.
 */
export function useCall(rule: Rule | null): TurnReading | null {
  const { subscribe, get, getServer, follow } =
    React.useContext(LiveSourceContext)
  // The status brings the same rule again and again, every time as another object.
  const named = JSON.stringify(rule)
  React.useEffect(() => {
    follow?.(JSON.parse(named) as Rule | null)
    return () => follow?.(null)
  }, [follow, named])
  return React.useSyncExternalStore(
    subscribe,
    () => callOf(get()),
    () => callOf(getServer())
  )
}

/**
 * Everybody's own choices and how to change them. Turning on sound or notifications
 * must happen in a click: the browser then allows them, or asks. When the answer
 * is no, `notifications` turns itself off again.
 */
export function useSettings(): [Settings, (change: Partial<Settings>) => void] {
  const current = React.useSyncExternalStore(
    settings.subscribe,
    settings.get,
    () => DEFAULT_SETTINGS
  )
  return [current, account.change]
}

const ASKING: AccountState = { kind: "asking" }

/** Whether the choices that follow the person have reached their account. */
export const useAccountState = (): AccountState =>
  React.useSyncExternalStore(account.subscribe, account.get, () => ASKING)

/** Brings the choices from the account. Asking again within a minute does nothing. */
export const refreshSettings = (): Promise<void> => account.refresh()
/** Reads and saves again after something went wrong. */
export const retrySettings = (): Promise<void> => account.retry()

type NotificationAccess = ReturnType<typeof notificationAccess>

/** The browser's answer can change here, in its own menus, or by the question it asks. */
function onAccessChange(listener: () => void): () => void {
  const leave = settings.subscribe(listener)
  let status: PermissionStatus | null = null
  let isGone = false
  navigator.permissions
    ?.query({ name: "notifications" })
    .then((found) => {
      if (isGone) return
      status = found
      found.addEventListener("change", listener)
      listener()
    })
    // Not every browser answers this. The settings and the way back to the page still tell.
    .catch(() => undefined)
  window.addEventListener("focus", listener)
  return () => {
    isGone = true
    leave()
    status?.removeEventListener("change", listener)
    window.removeEventListener("focus", listener)
  }
}

/** What the browser says about notifications from this site, kept up to date. */
export const useNotificationAccess = (): NotificationAccess =>
  React.useSyncExternalStore(
    onAccessChange,
    notificationAccess,
    () => "default" as const
  )

/** Tells of a buy of the bot with a sound, and with a notification while somebody looks elsewhere. Silent unless it was asked for. */
export const alertOfBuy = createBuyAlert({
  settings,
  chime,
  tell: showBuy,
  isWatched: () => document.hasFocus(),
})

/** Plays the tones of a call for yes. Call it from a click. */
export async function playTestSound(): Promise<void> {
  await chime.wake()
  chime.play("up")
}

/** Shows the first notification once more. False when the browser did not show it. */
export const showTestNotification = (): Promise<boolean> => browserBanner.ask()
