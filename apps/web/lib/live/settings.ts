/**
 * Everybody's choices as this browser knows them. This copy is what the page and
 * the worker go by, so a change counts at once and without a network. What
 * follows the person is also kept in their account: see `../settings/account.ts`.
 * Whose choices they are, and where they are kept, is in `../settings/who.ts`.
 */
import { DEFAULT_SETTINGS, validSettings } from "../settings/values"
import type { Settings } from "../settings/values"
import { accountHere, keepOnly, settingsKey } from "../settings/who"
import type { SettingsStorage } from "../settings/who"

export { DEFAULT_SETTINGS } from "../settings/values"
export type { Settings } from "../settings/values"

/** Reads what was saved, field by field: anything missing or damaged falls back to its default. */
export function readSettings(saved: string | null): Settings {
  let fields: unknown = null
  try {
    fields = JSON.parse(saved ?? "null")
  } catch {
    // Damaged as a whole, so all fields are missing.
  }
  return { ...DEFAULT_SETTINGS, ...validSettings(fields) }
}

export interface SettingsStore {
  /** Whose settings these are. Null while nobody is signed in. */
  readonly account: string | null
  /**
   * Whether this browser may still keep something for that account. Not once
   * they have signed out, or somebody else has signed in, in another tab.
   */
  mayKeep(): boolean
  /** The same object until something changes. */
  get(): Settings
  change(part: Partial<Settings>): void
  /** Calls back after every change, also one made in another tab. Returns the way out. */
  subscribe(listener: () => void): () => void
}

/** @param storage Null where the browser offers none. The choices then last until the page is closed. */
export function createSettingsStore(
  storage: SettingsStorage | null,
  /** Where the browser announces changes made in other tabs. */
  tabs: Pick<Window, "addEventListener"> | null = null,
  /** Who is signed in at this moment. With nobody the choices last until the page is closed. */
  whoIsHere: () => string | null = accountHere
): SettingsStore {
  /** Whom this page was served for. It stays theirs until it is loaded again. */
  const account = whoIsHere()
  const mayKeep = () => account !== null && whoIsHere() === account
  const listeners = new Set<() => void>()
  const place = account === null ? null : settingsKey(account)
  try {
    if (storage) keepOnly(storage, account)
  } catch {
    // Full or blocked. What is read below is under this account's name all the same.
  }
  let current = readSettings(load())

  function load(): string | null {
    try {
      return place === null ? null : (storage?.getItem(place) ?? null)
    } catch {
      return null
    }
  }

  function set(next: Settings): void {
    current = next
    for (const listener of listeners) listener()
  }

  tabs?.addEventListener("storage", ({ key }) => {
    // The key is null when everything was cleared.
    if (key === null || key === place) set(readSettings(load()))
  })

  return {
    account,
    mayKeep,
    get: () => current,
    change(part) {
      const next = { ...current, ...part }
      try {
        if (place !== null && mayKeep())
          storage?.setItem(place, JSON.stringify(next))
      } catch {
        // Full or blocked. The choice still counts until the page is closed.
      }
      set(next)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
