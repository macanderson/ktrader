import { describe, expect, it } from "vitest"

import { bitcoinDays } from "../testing/bitcoin-days"
import { withWindowStrikes } from "./ladder-hour"

const [DAY] = bitcoinDays({ seed: 1, days: 1, levels: 4 })
if (!DAY) throw new Error("There is no made-up day.")
const { windows, hourly } = DAY

describe("withWindowStrikes", () => {
  it("gives every level the strike of the 15-minute window that closes with its hour", () => {
    const known = withWindowStrikes(hourly, windows)
    expect(known).toHaveLength(24 * 4)
    for (const level of known) {
      const window = windows.find(({ closeTs }) => closeTs === level.closeTs)
      expect(level.windowStrike).toBe(window?.floorStrike)
    }
  })

  it("takes no window of another coin, and leaves what is known alone", () => {
    const ether = windows.map((window) => ({ ...window, coin: "ETH" }))
    const none = withWindowStrikes(hourly, ether)
    expect(none.every((level, i) => level === hourly[i])).toBe(true)
    const known = withWindowStrikes(hourly, windows)
    const again = withWindowStrikes(known, [])
    expect(again.every((level, i) => level === known[i])).toBe(true)
  })
})
