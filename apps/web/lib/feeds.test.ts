import type { FeedHealth, FeedState } from "@ktrader/core"
import { createScenario } from "@ktrader/core/testing/scenario"
import { describe, expect, it } from "vitest"

import { isPractice, worstFeed } from "./feeds"

const feed = (id: string, state: FeedState): FeedHealth => ({
  id,
  label: id,
  state,
  lastTs: null,
  delayMs: null,
  note: null,
})

describe("worstFeed", () => {
  it("names the feed in the worst shape, wherever it stands", () => {
    const live = feed("kalshi", "live")
    const slow = feed("kraken", "delayed")
    const dead = feed("bitstamp", "down")
    const starting = feed("index", "connecting")
    expect(worstFeed([live, slow, dead, starting])).toBe(dead)
    expect(worstFeed([live, starting, slow])).toBe(slow)
    expect(worstFeed([live, starting])).toBe(starting)
    expect(worstFeed([live])).toBe(live)
  })

  it("knows nothing before the first report", () => {
    expect(worstFeed([])).toBeNull()
  })
})

describe("isPractice", () => {
  it("recognizes the made-up market by what it says about itself", () => {
    const scenario = createScenario({ seed: 1, startTs: 1_796_842_800_000 })
    const reports = Array.from({ length: 10 }, () => scenario.next())
      .flat()
      .flatMap((event) => (event.type === "health" ? [event.feeds] : []))
    expect(reports.length).toBeGreaterThan(0)
    expect(reports.every(isPractice)).toBe(true)
  })

  it("does not mistake real feeds for it", () => {
    expect(isPractice([feed("kalshi", "live"), feed("index", "down")])).toBe(
      false
    )
  })
})
