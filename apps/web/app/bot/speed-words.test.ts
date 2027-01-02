import { describe, expect, it } from "vitest"

import { clockWords, secondsWords, speedWords } from "./speed-words"

const of = (middleMs: number, slowMs = middleMs) => ({
  count: 9,
  middleMs,
  slowMs,
})

describe("the words for how fast the bot is", () => {
  it("gives seconds with one decimal", () => {
    expect(secondsWords(0)).toBe("0.0 s")
    expect(secondsWords(1_300)).toBe("1.3 s")
    expect(secondsWords(59_000)).toBe("59 s")
  })

  it("says how far the index was behind while no order was timed", () => {
    expect(speedWords({ day: { index: of(1_300), minute: of(59_000) } })).toBe(
      "In the middle, the index was 1.3 s behind the price."
    )
    expect(speedWords({ day: { index: of(0) } })).toBe(
      "In the middle, the index was not behind the price."
    )
  })

  it("names the slowest step once an order was timed", () => {
    const day = {
      index: of(400),
      minute: of(59_000),
      decided: of(100),
      saved: of(900),
      sent: of(0),
      answered: of(200),
    }
    expect(speedWords({ day })).toBe(
      'The slowest step is "Writes": 0.9 s in the middle.'
    )
  })

  it("says so when nothing was measured", () => {
    expect(speedWords({ day: {} })).toBe(
      "Nothing was measured in the last 24 hours."
    )
  })
})

describe("the words for a clock that is wrong", () => {
  it("say which way the computer's clock is off, and that nothing has to be done", () => {
    expect(clockWords(2_000)).toBe(
      "The clock of the bot's computer is 2.0 s behind Kalshi's. The bot goes by Kalshi's time, so this costs no orders and there is nothing to do."
    )
    expect(clockWords(-600_000)).toContain("is 600 s ahead of Kalshi's.")
  })

  it("are none while the two clocks agree", () => {
    expect(clockWords(undefined)).toBeNull()
  })
})
