import type { FeedState, LiveEvent } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { priceNews } from "./log"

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
