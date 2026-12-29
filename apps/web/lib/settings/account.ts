/**
 * Keeps the settings that follow the person in step with their account.
 *
 * The browser's copy comes first: a change counts here at once, and is sent
 * afterwards. What could not be sent is remembered by name, across reloads, and
 * sent the next time the account answers. So the rules for who wins are:
 *
 * 1. A change made here that the account has not got yet wins over the account.
 * 2. Otherwise what the account holds wins over this browser.
 * 3. Where the account holds nothing, a choice made here before is carried over.
 *
 * "Here" is what this browser keeps for this one account, see `who.ts`. When
 * somebody else has signed in since the page was loaded, nothing is sent and
 * nothing is taken over.
 */
import type { SettingsStore } from "../live/settings"
import { SETTINGS_API } from "./api"
import {
  ACCOUNT_KEYS,
  DEFAULT_SETTINGS,
  fieldsIn,
  findSetting,
  pickSettings,
  validSettings,
} from "./values"
import type { SettingKey, Settings } from "./values"
import { unsavedKey } from "./who"

/** Coming back to the settings a moment later does not ask again: every question wakes the database. */
const FRESH_MS = 60_000

export type AccountState =
  /** Nothing is known yet. */
  | { kind: "asking" }
  /** No account to save to. */
  | { kind: "browser_only"; why: "practice" | "no_database" }
  | { kind: "saving" }
  | { kind: "saved" }
  /** What is wrong, as whole sentences, and whether a change made here still waits to be saved. */
  | { kind: "failed"; isWaiting: boolean; problem: string }

export interface AccountOptions {
  settings: SettingsStore
  storage: Pick<Storage, "getItem" | "setItem"> | null
  /** Asks this app's own server. */
  send: typeof fetch
  /** Practice mode runs without a server. */
  practice: boolean
  now(): number
}

export interface AccountSettings {
  get(): AccountState
  subscribe(listener: () => void): () => void
  /** Changes settings here and, for those that follow the person, in the account. */
  change(part: Partial<Settings>): void
  /** Reads the account and sends what it has not got yet. */
  refresh(): Promise<void>
  /** The same, however recently it was asked. */
  retry(): Promise<void>
}

/** What the page of one person says once another has signed in, in another tab. */
export const OTHER_ACCOUNT =
  "Somebody else has signed in to ktrader in this browser. Load this page again to see their settings."

const OFFLINE =
  "ktrader's server did not answer. Check your connection, then try again."

type Reply =
  | { ok: true; body: Readonly<Record<string, unknown>> }
  /** `final` when asking again would get the same answer. */
  | { ok: false; final: boolean; problem: string }

const isSettingKey = (key: unknown): key is SettingKey =>
  typeof key === "string" && findSetting(key) !== undefined

const namesIn = (value: unknown): SettingKey[] =>
  Array.isArray(value) ? value.filter(isSettingKey) : []

export function createAccountSettings({
  settings,
  storage,
  send,
  practice,
  now,
}: AccountOptions): AccountSettings {
  const listeners = new Set<() => void>()
  const { account } = settings
  const place = account === null ? null : unsavedKey(account)
  let state: AccountState = practice
    ? { kind: "browser_only", why: "practice" }
    : { kind: "asking" }
  /** What the account is known to hold, to go back to when it refuses a change. */
  let held: Partial<Settings> = {}
  let unsavedHere: readonly SettingKey[] = []
  /** Whether the browser took the last list. If not, its copy is old and would be sent for ever. */
  let isKept = true
  let readAt = -Infinity
  let running: Promise<void> | null = null

  function set(next: AccountState): void {
    state = next
    for (const listener of listeners) listener()
  }

  /** Read anew every time: another tab may have sent some of it. */
  function unsaved(): readonly SettingKey[] {
    if (!isKept || place === null) return unsavedHere
    try {
      const kept = storage?.getItem(place)
      if (kept != null)
        return namesIn(JSON.parse(kept)).filter((key) =>
          ACCOUNT_KEYS.includes(key)
        )
    } catch {
      // Blocked or damaged. What this page remembers has to do.
    }
    return unsavedHere
  }

  function setUnsaved(keys: Iterable<SettingKey>): void {
    unsavedHere = [...new Set(keys)]
    try {
      isKept = settings.mayKeep()
      if (isKept && place !== null)
        storage?.setItem(place, JSON.stringify(unsavedHere))
    } catch {
      // Full or blocked. It is still sent for as long as the page is open.
      isKept = false
    }
  }

  const forget = (keys: readonly SettingKey[]): void =>
    setUnsaved(unsaved().filter((key) => !keys.includes(key)))

  async function ask(init?: RequestInit): Promise<Reply> {
    let response: Response
    let body: Readonly<Record<string, unknown>>
    try {
      response = await send(SETTINGS_API, init)
      body = fieldsIn(await response.json())
    } catch {
      return { ok: false, final: false, problem: OFFLINE }
    }
    if (response.ok) return { ok: true, body }
    return {
      ok: false,
      // After signing in again the same change goes through.
      final:
        response.status >= 400 &&
        response.status < 500 &&
        response.status !== 401,
      problem: typeof body.error === "string" ? body.error : OFFLINE,
    }
  }

  /** Brings this browser in line with the account, by the rules at the top. */
  function adopt(body: Readonly<Record<string, unknown>>): void {
    held = validSettings(body.values)
    const locked = namesIn(body.locked)
    forget(locked)
    const waiting = new Set(unsaved())
    const current = settings.get()
    const next: Partial<Settings> = pickSettings(DEFAULT_SETTINGS, locked)
    for (const key of ACCOUNT_KEYS) {
      if (locked.includes(key) || waiting.has(key)) continue
      if (key in held)
        Object.assign(next, pickSettings({ ...current, ...held }, [key]))
      else if (current[key] !== DEFAULT_SETTINGS[key]) waiting.add(key)
    }
    setUnsaved(waiting)
    applyHere(next)
  }

  /** Tells the page and the worker only when something is really different. */
  function applyHere(part: Partial<Settings>): void {
    const current = settings.get()
    const next = { ...current, ...part }
    if (
      Object.entries(next).some(
        ([key, value]) => isSettingKey(key) && current[key] !== value
      )
    )
      settings.change(part)
  }

  async function read(): Promise<boolean> {
    const reply = await ask()
    if (!reply.ok) {
      set({
        kind: "failed",
        isWaiting: unsaved().length > 0,
        problem: reply.problem,
      })
      return false
    }
    const theirs = reply.body.account
    if (account !== null && typeof theirs === "string" && theirs !== account) {
      set({ kind: "failed", isWaiting: false, problem: OTHER_ACCOUNT })
      return false
    }
    readAt = now()
    if (reply.body.storage !== "account") {
      set({ kind: "browser_only", why: "no_database" })
      return false
    }
    adopt(reply.body)
    return true
  }

  /** Sends until there is nothing left. What changes on the way goes with the next round. */
  async function sendAll(): Promise<void> {
    for (let keys = unsaved(); keys.length > 0; keys = unsaved()) {
      set({ kind: "saving" })
      const values = pickSettings(settings.get(), keys)
      const reply = await ask({
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The server refuses it when the session is somebody else's by now.
        body: JSON.stringify({ ...(account !== null && { account }), values }),
        // It arrives even when the page is closed right after the change.
        keepalive: true,
      })
      if (!reply.ok) {
        if (reply.final) {
          forget(keys)
          // Back to what the account holds, so that this browser does not claim otherwise.
          applyHere(pickSettings({ ...DEFAULT_SETTINGS, ...held }, keys))
        }
        return set({
          kind: "failed",
          isWaiting: !reply.final,
          problem: reply.problem,
        })
      }
      held = { ...held, ...values }
      const current = settings.get()
      forget(keys.filter((key) => current[key] === values[key]))
    }
    set({ kind: "saved" })
  }

  /** One conversation at a time. Whoever asks meanwhile waits for the same one. */
  function talk(isRead: boolean): Promise<void> {
    if (practice) return Promise.resolve()
    running ??= (async () => {
      if (!isRead || (await read())) await sendAll()
    })().finally(() => {
      running = null
    })
    return running
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    change(part) {
      settings.change(part)
      const keys = ACCOUNT_KEYS.filter((key) => key in part)
      if (keys.length === 0) return
      setUnsaved([...unsaved(), ...keys])
      if (state.kind === "browser_only") return
      // Until the account has answered once, nobody knows whether there is one.
      void talk(state.kind === "asking" || state.kind === "failed")
    },
    refresh: () => (now() - readAt < FRESH_MS ? Promise.resolve() : talk(true)),
    retry: () => talk(true),
  }
}
