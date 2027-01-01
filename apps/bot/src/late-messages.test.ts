import type { FeedHealth, LiveEvent } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { BEAT_MS, LateMessages } from "./late-messages"

const MINUTE = 60_000
const START = Date.UTC(2026, 11, 28, 15)

/** A thread whose time, work and processor the test decides. */
function thread() {
  let now = START
  const used = { busyMs: 0, processorMs: 0 }
  const lines: string[] = []
  const lateMessages = new LateMessages({
    now: () => now,
    steady: () => now,
    log: (_level, message) => lines.push(message),
    use: () => ({ ...used }),
  })
  const feed = (state: FeedHealth["state"], delayMs: number | null): void => {
    const kalshi = {
      id: "kalshi",
      label: "Kalshi",
      state,
      lastTs: now,
      delayMs,
      note: null,
    } as const
    const event: LiveEvent = { type: "health", feeds: [kalshi] }
    lateMessages.hear(event)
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
  it("goes on over a lost line and over less than a minute in time", () => {
    const { lateMessages, lines, feed, pass, at } = thread()
    pass(BEAT_MS)
    feed("live", 200)
    expect(lateMessages.report().spell).toBeNull()
    pass(BEAT_MS, { busy: 1, processor: 0.5 })
    feed("connecting", 1_600)
    const sinceTs = at()
    for (let i = 0; i < 40; i++) {
      pass(BEAT_MS, { busy: 1, processor: 0.5 })
      feed("connecting", 9_700)
    }
    // The line is cut, and prices are polled until there is another one.
    pass(BEAT_MS)
    feed("delayed", null)
    for (let i = 0; i < 50; i++) {
      pass(BEAT_MS)
      feed("live", 100)
    }
    feed("connecting", 2_000)
    expect(lateMessages.report().spell).toEqual({
      sinceTs,
      lastTs: at(),
      worstMs: 9_700,
      busy: 44,
      processor: 22,
    })
    expect(lines).toEqual([])
    const { spell } = lateMessages.report()
    for (let i = 0; i < 60; i++) {
      pass(BEAT_MS)
      feed("live", 100)
    }
    // It is over, gets its one line, and stays readable.
    expect(lateMessages.report().spell).toEqual(spell)
    expect(lines).toEqual([
      "For 91 seconds Kalshi's messages came up to 9.7 seconds late. The bot's thread had work for 44% of that time and a processor for 22%.",
    ])
    pass(MINUTE)
    feed("connecting", 3_000)
    expect(lateMessages.report().spell).toMatchObject({
      sinceTs: at(),
      worstMs: 3_000,
    })
  })

  it("is not a line that is lost without late messages before it", () => {
    const { lateMessages, feed, pass } = thread()
    feed("connecting", null)
    pass(BEAT_MS)
    feed("delayed", null)
    feed("connecting", 1_500)
    expect(lateMessages.report().spell).toBeNull()
  })
})

it("counts what this thread itself has used", () => {
  let now = START
  const lateMessages = new LateMessages({
    now: () => now,
    steady: () => now,
    log: () => undefined,
  })
  const before = process.threadCpuUsage().user
  // Work until the thread has had its processor for a while, however long that takes.
  while (process.threadCpuUsage().user - before < 50_000) Math.hypot(now, 3)
  now += 50
  lateMessages.hear({
    type: "health",
    feeds: [
      {
        id: "kalshi",
        label: "Kalshi",
        state: "connecting",
        lastTs: null,
        delayMs: 5_000,
        note: null,
      },
    ],
  })
  expect(lateMessages.report().spell?.processor).toBe(100)
})
