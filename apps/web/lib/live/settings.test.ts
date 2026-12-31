import { describe, expect, it } from "vitest"

import { fakeStorage } from "../settings/testing"
import { createSettingsStore, DEFAULT_SETTINGS, readSettings } from "./settings"

const OWNERS = "ktrader.account.owner.settings"

const chosen = {
  bankroll: 250_000_000,
  risk: 500,
  maxTrade: 25_000_000,
  sound: true,
  notifications: true,
  backgroundAlerts: true,
  botAlerts: true,
  watchFalseAlarms: "monthly",
  watchTellsDoubt: true,
}

/** What a browser keeps for one site, and a way to pretend that another tab changed it. */
function browser(saved?: string) {
  const kept = new Map<string, string>(
    saved === undefined ? [] : [[OWNERS, saved]]
  )
  let announce = (_event: { key: string | null }) => {}
  return {
    kept,
    storage: fakeStorage(kept),
    tabs: {
      addEventListener(_type: string, listener: unknown) {
        announce = listener as typeof announce
      },
    },
    otherTab(key: string | null, value?: string) {
      if (value === undefined) kept.clear()
      else kept.set(String(key), value)
      announce({ key })
    },
  }
}

describe("readSettings", () => {
  it("reads what was saved", () => {
    expect(readSettings(JSON.stringify(chosen))).toEqual(chosen)
  })

  it.each([
    ["careful", 500],
    ["standard", 1_000],
  ])("reads the size %s from before it was a percentage", (name, share) => {
    expect(readSettings(JSON.stringify({ ...chosen, risk: name }))).toEqual({
      ...chosen,
      risk: share,
    })
  })

  it.each([null, "", "{", "null", "[]", "7", '"sound"', '{"other":1}'])(
    "falls back to the defaults for %s",
    (saved) => {
      expect(readSettings(saved)).toEqual(DEFAULT_SETTINGS)
    }
  )

  it("replaces only the fields that are damaged", () => {
    const damaged = [
      { bankroll: -1 },
      { bankroll: 0.5 },
      { bankroll: 0 },
      { bankroll: 1_000_001 },
      { bankroll: "1000" },
      { bankroll: null },
      { risk: "bold" },
      { risk: "toString" },
      { risk: 0 },
      { risk: -5_000 },
      { risk: 12.5 },
      { maxTrade: -10_000 },
      { maxTrade: 9_999 },
      { maxTrade: null },
      { sound: 1 },
      { notifications: "yes" },
      { botAlerts: 1 },
      { watchFalseAlarms: 12 },
      { watchFalseAlarms: "never" },
    ]
    for (const part of damaged) {
      const [field] = Object.keys(part) as (keyof typeof DEFAULT_SETTINGS)[]
      expect(readSettings(JSON.stringify({ ...chosen, ...part }))).toEqual({
        ...chosen,
        ...(field && { [field]: DEFAULT_SETTINGS[field] }),
      })
    }
  })
})

it("keeps a share above the whole Kelly stake", () => {
  for (const risk of [10_001, 25_000, 1_000_000])
    expect(readSettings(JSON.stringify({ risk })).risk).toBe(risk)
})

describe("createSettingsStore", () => {
  it("saves a change, tells everyone, and finds it the next time", () => {
    const { storage } = browser()
    const store = createSettingsStore(storage, null, () => "owner")
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
    let told = 0
    const leave = store.subscribe(() => told++)
    store.change({ sound: true })
    expect(store.get()).toEqual({ ...DEFAULT_SETTINGS, sound: true })
    expect(store.get()).toBe(store.get())
    leave()
    store.change({ bankroll: 5_000_000 })
    expect(told).toBe(1)
    expect(createSettingsStore(storage, null, () => "owner").get()).toEqual({
      ...DEFAULT_SETTINGS,
      sound: true,
      bankroll: 5_000_000,
    })
  })

  it("follows changes made in another tab", () => {
    const { storage, tabs, otherTab } = browser(JSON.stringify(chosen))
    const store = createSettingsStore(storage, tabs, () => "owner")
    let told = 0
    store.subscribe(() => told++)
    otherTab(OWNERS, JSON.stringify({ ...chosen, sound: false }))
    expect(store.get()).toEqual({ ...chosen, sound: false })
    otherTab("somebody.else", "1")
    expect(told).toBe(1)
    // Cleared by the browser's own menu.
    otherTab(null)
    expect(store.get()).toEqual(DEFAULT_SETTINGS)
  })

  it("works without a storage, and with one that refuses", () => {
    const refuse = () => {
      throw new Error("blocked")
    }
    const blocked = {
      length: 0,
      key: refuse,
      getItem: refuse,
      setItem: refuse,
      removeItem: refuse,
    }
    for (const storage of [null, blocked]) {
      const store = createSettingsStore(storage, null, () => "owner")
      store.change({ risk: 500 })
      expect(store.get()).toEqual({ ...DEFAULT_SETTINGS, risk: 500 })
    }
  })

  it("keeps nothing while nobody is signed in", () => {
    const { kept, storage } = browser()
    const store = createSettingsStore(storage, null, () => null)
    store.change({ risk: 500 })
    expect(store.get().risk).toBe(500)
    expect(store.account).toBeNull()
    expect([...kept]).toEqual([])
  })

  it("keeps nothing more in an old tab once they have signed out", () => {
    const { kept, storage } = browser()
    let here: string | null = "owner"
    const store = createSettingsStore(storage, null, () => here)
    store.change({ risk: 500 })
    expect([...kept.keys()]).toEqual([OWNERS])
    for (const next of [null, "somebody-else"]) {
      here = next
      kept.clear()
      store.change({ sound: true })
      expect(store.get().sound).toBe(true)
      expect([...kept]).toEqual([])
    }
  })
})
