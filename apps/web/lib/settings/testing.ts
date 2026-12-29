/** What a browser keeps for one site, in a map that a test can look into. */
import type { SettingsStorage } from "./who"

export const fakeStorage = (
  kept: Map<string, string> = new Map<string, string>()
): SettingsStorage => ({
  get length() {
    return kept.size
  },
  key: (index) => [...kept.keys()][index] ?? null,
  getItem: (key) => kept.get(key) ?? null,
  setItem: (key, value) => void kept.set(key, value),
  removeItem: (key) => void kept.delete(key),
})
