import type { SpeedReport } from "@ktrader/core/records/speed"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { SpeedPanel } from "./bot-speed"

/** The words of the panel in the order they are read. */
const words = (speed: SpeedReport | undefined): string =>
  renderToStaticMarkup(<SpeedPanel speed={speed} />)
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")

const day: SpeedReport["day"] = {
  index: { count: 1_248, middleMs: 600, slowMs: 1_400 },
  minute: { count: 1_248, middleMs: 0, slowMs: 59_000 },
}

describe("how fast the bot is", () => {
  it("shows the middle and the slowest tenth of what was measured, and no row for the rest", () => {
    const text = words({ sinceTs: 0, day })
    expect(text).toContain("the index was 0.6 s behind the price")
    expect(text).toMatch(
      /Index behind the price .* 0\.6 s 1\.4 s or more 1,248/
    )
    expect(text).toMatch(/Newest minute in the forecast .* 0\.0 s 59 s or more/)
    expect(text).not.toContain("Writes")
  })

  it("has a row for each step of an order once it was timed", () => {
    const step = (middleMs: number) => ({ count: 4, middleMs, slowMs: 900 })
    const text = words({
      sinceTs: 0,
      day: {
        ...day,
        decided: step(100),
        saved: step(700),
        sent: step(0),
        answered: step(200),
      },
    })
    expect(text).toContain('The slowest step is "Writes": 0.7 s')
    for (const name of ["Decision", "Writes", "Sending", "Exchange's answer"])
      expect(text).toContain(name)
  })

  it("says what is missing when nothing was measured", () => {
    expect(words(undefined)).toContain("Nothing measured yet")
    expect(words({ sinceTs: 0, day: {} })).toContain("Nothing measured yet")
  })
})
