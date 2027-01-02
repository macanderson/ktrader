import { describe, expect, it } from "vitest"

import { evenly, safe, widthOf, wrap, wrapRuns } from "./measure"

describe("words on paper", () => {
  it("says what the font has no sign for with others, and never leaves a hole", () => {
    expect(safe("−$4.12 at 3:45 PM → ₿")).toBe("−$4.12 at 3:45 PM to ?")
    expect(safe("≤ 3\u202fPM")).toBe("<= 3 PM")
    expect(safe("Zoë, 98% – “quoted” …")).toBe("Zoë, 98% – “quoted” …")
  })

  it("gives every digit the same width, so that numbers line up", () => {
    const widths = [..."0123456789"].map((digit) => widthOf(digit, 10))
    expect(new Set(widths).size).toBe(1)
  })

  it("ends a line where the room ends, also within a word that is too long", () => {
    for (const text of [
      "A sentence of several words that needs more than one line.",
      "KXBTC15M-26DEC301715-15-AND-A-VERY-LONG-NAME-WITHOUT-ANY-SPACE",
    ]) {
      const lines = wrap(text, 12, 120)
      expect(lines.length).toBeGreaterThan(2)
      for (const line of lines)
        expect(widthOf(line, 12)).toBeLessThanOrEqual(120)
      expect(lines.join("").replaceAll(" ", "")).toBe(text.replaceAll(" ", ""))
    }
  })

  it("breaks a title so that no word is left alone", () => {
    const title = "ktrader statement, Dec 1, 2026 to Jan 2, 2027"
    const room = widthOf("ktrader statement, Dec 1, 2026 to Jan", 24, true)
    expect(wrap(title, 24, room, true)[1]).toBe("2, 2027")
    const lines = evenly(title, 24, room, true)
    expect(lines).toHaveLength(2)
    expect(widthOf(lines[1] ?? "", 24, true)).toBeGreaterThan(room / 3)
    expect(lines.join(" ")).toBe(title)
    expect(evenly("Short", 24, room, true)).toEqual(["Short"])
  })

  it("keeps bold words bold over the end of a line", () => {
    const lines = wrapRuns(
      [
        { text: "Plain and then ", strong: false },
        { text: "bold words that go on", strong: true },
      ],
      12,
      110
    )
    expect(lines.length).toBeGreaterThan(1)
    expect(lines.at(-1)?.every(({ strong }) => strong)).toBe(true)
  })
})
