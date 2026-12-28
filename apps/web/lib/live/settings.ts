/** The owner's choices, kept in this browser and nowhere else. */
import { DOLLAR } from "@ktrader/core"
import type { Micros } from "@ktrader/core"
import { RISK_PROFILES } from "@ktrader/core/live/risk-profile"
import type { RiskProfile } from "@ktrader/core/live/risk-profile"

export interface Settings {
  /** Money set aside for trading. Suggested sizes are a share of it. */
  bankroll: Micros
  risk: RiskProfile
  sound: boolean
  notifications: boolean
  /** Keep watching the market while the page is out of sight, to go on alerting. */
  backgroundAlerts: boolean
}

export const DEFAULT_SETTINGS: Settings = {
  bankroll: 1_000 * DOLLAR,
  risk: "standard",
  sound: false,
  notifications: false,
  backgroundAlerts: false,
}

const KEY = "ktrader.settings"

const isAmount = (value: unknown): value is Micros =>
  Number.isSafeInteger(value) && Number(value) >= 0
const isRisk = (value: unknown): value is RiskProfile =>
  typeof value === "string" && Object.hasOwn(RISK_PROFILES, value)
const isSwitch = (value: unknown): value is boolean =>
  typeof value === "boolean"

/** Reads what was saved, field by field: anything missing or damaged falls back to its default. */
export function readSettings(saved: string | null): Settings {
  let fields: Partial<Record<keyof Settings, unknown>> = {}
  try {
    fields = Object(JSON.parse(saved ?? "null")) as typeof fields
  } catch {
    // Damaged as a whole, so all fields are missing.
  }
  const pick = <T>(
    key: keyof Settings,
    isValid: (value: unknown) => value is T,
    fallback: T
  ): T => {
    const value = fields[key]
    return isValid(value) ? value : fallback
  }
  const { bankroll, risk, sound, notifications, backgroundAlerts } =
    DEFAULT_SETTINGS
  return {
    bankroll: pick("bankroll", isAmount, bankroll),
    risk: pick("risk", isRisk, risk),
    sound: pick("sound", isSwitch, sound),
    notifications: pick("notifications", isSwitch, notifications),
    backgroundAlerts: pick("backgroundAlerts", isSwitch, backgroundAlerts),
  }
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
