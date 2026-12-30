import type { FeedState, LiveEvent } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { calmly, clockNews, jsonLog, priceNews } from "./log"

const health = (state: FeedState, note: string | null): LiveEvent => ({
  type: "health",
  feeds: [
    {
      id: "index",
      label: "",
      state: "down",
      lastTs: null,
      delayMs: null,
      note: "No index.",
    },
    { id: "kalshi", label: "Kalshi", state, lastTs: null, delayMs: null, note },
  ],
})

describe("what the log says about prices", () => {
  it("tells once when live prices begin and when they are gone, with the reason", () => {
    const lines: string[] = []
    const hear = priceNews((level, message) => {
      lines.push(`${level} ${message}`)
    })
    const refused = "Kalshi does not accept the key."
    hear(health("connecting", null))
    hear(health("live", null))
    hear(health("live", null))
    hear(health("connecting", null))
    hear(health("delayed", refused))
    hear(health("down", refused))
    hear({ type: "bye", reason: "The end." })
    hear(health("live", null))
    expect(lines).toEqual([
      "info Prices arrive live from Kalshi.",
      `warn ${refused}`,
      "info Prices arrive live from Kalshi.",
    ])
  })
})

describe("what the log says about the clock", () => {
  it("tells once when it clearly differs from Kalshi's, and once when it is right again", () => {
    const lines: string[] = []
    const hear = clockNews((level, message, { event }) => {
      lines.push(`${level} ${event} ${message}`)
    })
    const say = (clockGapMs?: number): void => {
      hear({
        type: "health",
        feeds: [
          {
            id: "kalshi",
            label: "Kalshi",
            state: "live",
            lastTs: null,
            delayMs: null,
            clockGapMs,
            note: null,
          },
        ],
      })
    }
    say(0)
    say(-900)
    say(-4_960)
    say(-4_990)
    // Nobody can tell after a new connection, which is no news.
    say()
    say(-700)
    say(-200)
    say(0)
    say(5_010)
    expect(lines).toEqual([
      "warn clock This computer's clock is at least 4.9 seconds ahead of Kalshi's, so set it right: the bot measures the time to a market's close with it.",
      "info clock This computer's clock and Kalshi's agree again.",
      "warn clock This computer's clock is at least 5.0 seconds behind Kalshi's, so set it right: the bot measures the time to a market's close with it.",
    ])
  })
})

describe("a line of the log", () => {
  it("is one JSON object that names the bot, the run and what happened", () => {
    const lines: string[] = []
    let botId: string | null = null
    const log = jsonLog(
      () => Date.UTC(2026, 11, 28, 15),
      () => botId,
      (line) => {
        lines.push(line)
      }
    )
    log("error", 'It broke:\n"twice".', { event: "bot_not_started" })
    botId = "owner"
    log("warn", "It ended.", { event: "run_ended", runId: "r1" })
    expect(lines.join("").split("\n").length).toBe(3)
    expect(lines.map((line): unknown => JSON.parse(line))).toEqual([
      {
        ts: "2026-12-28T15:00:00.000Z",
        level: "error",
        event: "bot_not_started",
        botId: null,
        runId: null,
        message: 'It broke:\n"twice".',
      },
      {
        ts: "2026-12-28T15:00:00.000Z",
        level: "warn",
        event: "run_ended",
        botId: "owner",
        runId: "r1",
        message: "It ended.",
      },
    ])
  })
})

describe("a failure in every look", () => {
  it("is said once a minute, and another one at once", () => {
    let now = 0
    const said: string[] = []
    const log = calmly(
      (_level, message) => void said.push(message),
      () => now
    )
    const fail = (message: string): void => {
      log("error", message, { event: "look_failed" })
    }
    fail("a")
    now = 59_999
    fail("a")
    fail("b")
    now = 119_999
    fail("b")
    log("info", "b", { event: "run_started" })
    expect(said).toEqual(["a", "b", "b", "b"])
  })
})
