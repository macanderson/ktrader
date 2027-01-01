import type { FeedHealth } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { BEAT_MS, LateMessages } from "./late-messages"

const MINUTE = 60_000
const START = Date.UTC(2026, 11, 28, 15)

/** A thread whose time, work and processor the test decides. */
function thread() {
  let now = START
  let delayTs = START
  const used = { busyMs: 0, processorMs: 0 }
  const lines: string[] = []
  const lateMessages = new LateMessages({
    now: () => now,
    steady: () => now,
    log: (_level, message) => lines.push(message),
    use: () => ({ ...used }),
  })
  /** One connection says how it is. `heard` is whether a message has come since it last did. */
  const feed = (
    state: FeedHealth["state"],
    delayMs: number | null,
    { heard = true, series = "KXBTC15M" } = {}
  ): void => {
    if (heard) delayTs = now
    lateMessages.hear(series, [
      {
        ...{ id: "kalshi", label: "Kalshi", state, note: null },
        ...{ lastTs: now, delayMs, delayTs },
      },
    ])
  }
  return {
    lateMessages,
    lines,
    feed,
    /** One pause of the loop, and the beat that comes after it. */
    pass: (ms: number, { busy = 0, processor = 0 } = {}): void => {
      now += ms
      used.busyMs += ms * busy
      used.processorMs += ms * processor
      lateMessages.beat()
    },
    at: () => now,
  }
}

describe("the longest pause of the thread", () => {
  it("is the one of the last hour, and a long one gets a line", () => {
    const { lateMessages, lines, pass } = thread()
    for (let i = 0; i < 5; i++) pass(BEAT_MS)
    expect(lateMessages.report().longestPauseMs).toBe(0)
    pass(BEAT_MS + 14_000)
    pass(BEAT_MS + 300)
    expect(lateMessages.report().longestPauseMs).toBe(14_000)
    expect(lines).toEqual([
      "The bot's thread stood still for 14.0 seconds. No message of Kalshi was read in that time.",
    ])
    for (let i = 0; i < 3_599; i++) pass(BEAT_MS)
    expect(lateMessages.report().longestPauseMs).toBe(300)
    for (let i = 0; i < 2; i++) pass(BEAT_MS)
    expect(lateMessages.report().longestPauseMs).toBe(0)
  })
})

describe("a spell of late messages", () => {
  it("counts the time in which they were late, and goes on over less than a minute without", () => {
    const { lateMessages, lines, feed, pass, at } = thread()
    feed("live", 200)
    expect(lateMessages.report().spell).toBeNull()
    for (let i = 0; i < 40; i++) {
      pass(BEAT_MS, { busy: 1, processor: 0.5 })
      feed("connecting", 9_700)
    }
    for (let i = 0; i < 50; i++) {
      pass(BEAT_MS)
      feed("live", 100)
    }
    pass(BEAT_MS)
    feed("connecting", 2_000)
    const { spell } = lateMessages.report()
    expect(spell).toEqual({
      sinceTs: START,
      lastTs: at(),
      lateMs: 41_000,
      worstMs: 9_700,
      busy: 44,
      processor: 22,
    })
    for (let i = 0; i < 60; i++) {
      expect(lines).toEqual([])
      pass(BEAT_MS)
      feed("live", 100)
    }
    pass(BEAT_MS)
    // It is over, gets its one line, and stays readable.
    expect(lateMessages.report().spell).toEqual(spell)
    expect(lines).toEqual([
      "Kalshi's messages came late for 41 seconds in all, by up to 9.7 seconds. The bot's thread had work for 44% of that time and a processor for 22%.",
    ])
    feed("connecting", 3_000)
    expect(lateMessages.report().spell).toMatchObject({
      sinceTs: at() - BEAT_MS,
      worstMs: 3_000,
    })
  })

  it("does not grow while the line is away, polled or silent, whatever it said before", () => {
    const { lateMessages, feed, pass, at } = thread()
    feed("live", 200)
    pass(5_000)
    // One message a little late, after five seconds without a word.
    feed("connecting", 1_600)
    const { spell } = lateMessages.report()
    expect(spell).toMatchObject({ lastTs: at(), lateMs: 1_600 })
    for (let i = 0; i < 20; i++) {
      pass(BEAT_MS)
      // The line is lost, or Kalshi only pings: the delay stays that of the last messages.
      feed("connecting", 1_600, { heard: false })
    }
    for (let i = 0; i < 20; i++) {
      pass(BEAT_MS)
      feed("delayed", null)
    }
    expect(lateMessages.report().spell).toEqual(spell)
  })

  it("is not a line that is lost without late messages before it", () => {
    const { lateMessages, feed, pass } = thread()
    feed("connecting", null)
    pass(BEAT_MS)
    feed("delayed", null)
    feed("connecting", 1_500)
    expect(lateMessages.report().spell).toBeNull()
  })

  it("takes every connection, and counts the time once when several are late", () => {
    const { lateMessages, feed, pass } = thread()
    for (let i = 0; i < 10; i++) {
      feed("live", 100)
      feed("connecting", 20_000, { series: "KXETH15M" })
      feed("connecting", 5_000, { series: "KXXRP15M" })
      pass(BEAT_MS)
    }
    expect(lateMessages.report().spell).toMatchObject({
      lateMs: 9_000,
      worstMs: 20_000,
    })
  })

  it("has the work of a thread that stood still, and goes on over a long pause", () => {
    const { lateMessages, lines, feed, pass } = thread()
    feed("live", 100)
    // The beat comes before the messages that waited.
    pass(35_000, { busy: 1, processor: 0.9 })
    feed("connecting", 35_000)
    expect(lateMessages.report().spell).toMatchObject({
      sinceTs: START,
      lateMs: 35_000,
      busy: 100,
      processor: 90,
    })
    pass(MINUTE + 10_000, { busy: 1, processor: 0.9 })
    feed("connecting", 60_000)
    expect(lateMessages.report().spell).toMatchObject({
      sinceTs: START,
      lateMs: 105_000,
    })
    expect(lines.filter((line) => line.startsWith("Kalshi's"))).toEqual([])
  })
})

it("counts what this thread itself has used", () => {
  let now = START
  const lateMessages = new LateMessages({
    now: () => now,
    steady: () => now,
    log: () => undefined,
  })
  const hear = (delayMs: number): void => {
    lateMessages.hear("KXBTC15M", [
      {
        ...{ id: "kalshi", label: "Kalshi", state: "connecting", note: null },
        ...{ lastTs: now, delayMs, delayTs: now },
      },
    ])
  }
  hear(0)
  const before = process.threadCpuUsage().user
  // Work until the thread has had its processor for a while, however long that takes.
  while (process.threadCpuUsage().user - before < 50_000) Math.hypot(now, 3)
  now += 50
  hear(5_000)
  expect(lateMessages.report().spell?.processor).toBe(100)
})
