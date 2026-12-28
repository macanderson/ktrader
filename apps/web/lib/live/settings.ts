/**
 * Everybody's choices as this browser knows them. This copy is what the page and
 * the worker go by, so a change counts at once and without a network. What
 * follows the person is also kept in their account: see `../settings/account.ts`.
 */
import { DEFAULT_SETTINGS, validSettings } from "../settings/values"
import type { Settings } from "../settings/values"

export { DEFAULT_SETTINGS } from "../settings/values"
export type { Settings } from "../settings/values"

const KEY = "ktrader.settings"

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
  /** The same object until something changes. */
  get(): Settings
  change(part: Partial<Settings>): void
  /** Calls back after every change, also one made in another tab. Returns the way out. */
  subscribe(listener: () => void): () => void
}

/** @param storage Null where the browser offers none. The choices then last until the page is closed. */
export function createSettingsStore(
  storage: Pick<Storage, "getItem" | "setItem"> | null,
  /** Where the browser announces changes made in other tabs. */
  tabs: Pick<Window, "addEventListener"> | null = null
): SettingsStore {
  const listeners = new Set<() => void>()
  let current = readSettings(load())

  function load(): string | null {
    try {
      return storage?.getItem(KEY) ?? null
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
    if (key === KEY || key === null) set(readSettings(load()))
  })

  return {
    get: () => current,
    change(part) {
      const next = { ...current, ...part }
      try {
        storage?.setItem(KEY, JSON.stringify(next))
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
