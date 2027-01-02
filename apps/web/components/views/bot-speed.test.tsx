import type { SpeedReport } from "@ktrader/core/records/speed"
import type { Tally } from "@ktrader/core/records/turn-counts"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { SpeedPanel } from "./bot-speed"

/** The words of the panel in the order they are read. */
const words = (
  speed: SpeedReport | undefined,
  clockGapMs?: number,
  tally?: Tally
): string =>
  renderToStaticMarkup(
    <SpeedPanel
      speed={speed}
      clockGapMs={clockGapMs}
      counts={
        tally && { sinceTs: 0, today: {}, day: tally, run: {}, windows: [] }
      }
    />
  )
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

  it("says how far the clock of the bot's computer is off, also before anything was measured", () => {
    for (const speed of [{ sinceTs: 0, day }, undefined]) {
      expect(words(speed)).not.toContain("clock")
      expect(words(speed, 2_040)).toContain(
        "The clock of the bot's computer is 2.0 s behind Kalshi's. The bot goes by Kalshi's time, so this costs no orders"
      )
      expect(words(speed, -600_000)).toContain("600 s ahead of Kalshi's.")
    }
  })

  it("says how many orders slow saves cost, and that saves are slow before they cost one", () => {
    const saved = (slowMs: number): SpeedReport => ({
      sinceTs: 0,
      day: { ...day, saved: { count: 40, middleMs: 200, slowMs } },
    })
    expect(words(saved(900), undefined, { ordered: 40 })).not.toContain(
      "Saving"
    )
    expect(words(saved(1_200), undefined, { ordered: 40 })).toContain(
      "Saving is slow: one in ten orders waited 1.2 s or more for it."
    )
    expect(
      words(saved(2_400), undefined, { too_late: 2, lost_to_saves: 2 })
    ).toContain("Saving took too long for 2 orders in the last 24 hours.")
    expect(words(undefined, undefined, { lost_to_saves: 1 })).toContain(
      "Saving took too long for 1 order in the last 24 hours. Its time was over before it could buy."
    )
  })

  it("goes by the wait for both saves together, where the bot measures that", () => {
    const wait = (slowMs: number) => ({ count: 40, middleMs: 200, slowMs })
    const text = (waitedMs: number): string =>
      words(
        {
          sinceTs: 0,
          day: { ...day, saved: wait(900), waited: wait(waitedMs) },
        },
        undefined,
        { ordered: 40 }
      )
    expect(text(1_900)).toContain(
      "Saving is slow: one in ten orders waited 1.9 s or more for it."
    )
    expect(text(1_900)).toMatch(/All saving .* 0\.2 s 1\.9 s or more 40/)
    expect(text(900)).not.toContain("Saving is slow")
  })

  it("says what is missing when nothing was measured", () => {
    expect(words(undefined)).toContain("Nothing measured yet")
    expect(words({ sinceTs: 0, day: {} })).toContain("Nothing measured yet")
  })
})
