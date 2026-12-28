import {
  PLAYBOOK_RULES,
  PLAYBOOK_SETTINGS,
} from "@ktrader/core/playbook/defaults"
import { memoryStore } from "@ktrader/db"
import type { Viewer } from "@ktrader/db/viewer"
import { describe, expect, it } from "vitest"

import type { BarsLoader } from "../bars"
import type { Clock } from "../clock"
import { systemClock } from "../clock"
import { readPlaybook } from "../playbook"
import { fakePast } from "../testing/fake-past"
import { readLearned } from "../trust"
import { BULK_PACE } from "./kalshi"
import { KALSHI_LEASE, takeLease } from "./lease"
import { learn } from "./learn"
import { blobLike } from "./testing/market"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** A Monday, a few seconds after a window closed. */
const NOW = Date.UTC(2026, 11, 28, 15) + 20 * SECOND
const viewer: Viewer = { userId: "owner", role: "owner" }
const playbook = { rules: PLAYBOOK_RULES, settings: PLAYBOOK_SETTINGS }
const LEASE = "jobs/leases/kalshi.json"

/** A clock that only moves when it is told to. */
function clockAt(start: number): Clock & { pass(ms: number): void } {
  let now = start
  return {
    ...systemClock,
    now: () => now,
    pass(ms) {
      now += ms
    },
  }
}

describe("learn", () => {
  it("catches up a day at a time, and then leaves Kalshi and the store alone", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const { load, asked } = fakePast({ ours: 0.7 })
    const request = {
      store,
      load,
      viewer,
      playbook,
      clock,
      until: NOW + 10 * MINUTE,
    }

    const first = await learn(request)
    expect(first).toMatchObject({ state: "up_to_date", problem: null })
    // A day at a time: 45 of them for the first series alone.
    expect(first.steps).toBeGreaterThan(45)
    expect(Object.keys(await readLearned(store)).sort()).toEqual([
      "KXBTC15M",
      "KXBTCD",
    ])
    expect(await readPlaybook(store, viewer, playbook)).not.toBeNull()

    asked.length = 0
    const version = (await store.read(LEASE))?.etag
    clock.pass(MINUTE)
    expect(await learn({ ...request, until: NOW + 11 * MINUTE })).toEqual({
      steps: 0,
      state: "up_to_date",
      problem: null,
    })
    expect(asked).toEqual([])
    // Nothing to read, so nothing was written either.
    expect((await store.read(LEASE))?.etag).toBe(version)
    // And whoever comes next finds the job free.
    expect(
      await takeLease(store, KALSHI_LEASE, clock.now(), clock.now() + 1)
    ).not.toBeNull()
  })

  it("starts another day only when there is time to finish it", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const past = fakePast()
    const slow: BarsLoader = (request, signal) => {
      clock.pass(100 * SECOND)
      return past.load(request, signal)
    }
    const report = await learn({
      store,
      load: slow,
      viewer,
      playbook,
      clock,
      until: NOW + 250 * SECOND,
    })
    expect(report).toEqual({ steps: 1, state: "behind", problem: null })
    expect(past.asked).toHaveLength(1)
  })

  it("asks for no more at once than it can read in the time it starts a step with", async () => {
    const { load, asked } = fakePast({ ours: 0.7 })
    await learn({
      store: blobLike(),
      load,
      viewer,
      playbook,
      clock: clockAt(NOW),
      until: NOW + 10 * MINUTE,
    })
    // An hour of hourly contracts is about 225 of Kalshi's tokens. A step only
    // starts with 200 seconds left, and one that is cut off has read for nothing.
    const hourly = asked.filter(({ series }) => series === "KXBTCD")
    expect(hourly.length).toBeGreaterThan(0)
    for (const { from, to } of hourly) {
      const tokens = ((to - from) / HOUR + 1) * 225
      expect(tokens / BULK_PACE.perSecond).toBeLessThan(200)
    }
  })

  it("leaves the reading to a run that is already at it", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const { load, asked } = fakePast()
    await takeLease(store, KALSHI_LEASE, NOW, NOW + 5 * MINUTE)
    const request = {
      store,
      load,
      viewer,
      playbook,
      clock,
      until: NOW + MINUTE,
    }
    expect(await learn(request)).toEqual({
      steps: 0,
      state: "busy",
      problem: null,
    })
    expect(asked).toEqual([])
    // That run never came back. Its lease runs out.
    clock.pass(5 * MINUTE)
    const later = await learn({ ...request, until: clock.now() + SECOND })
    expect(later.steps).toBeGreaterThan(0)
  })

  it("does nothing without a place to keep what it learns", async () => {
    const { load, asked } = fakePast()
    const report = await learn({
      store: memoryStore(),
      load,
      viewer,
      playbook,
      clock: clockAt(NOW),
      until: NOW + MINUTE,
    })
    expect(report).toEqual({
      steps: 0,
      state: "no_file_storage",
      problem: null,
    })
    expect(asked).toEqual([])
  })

  it("says what went wrong and frees the job for the next run", async () => {
    const store = blobLike()
    const clock = clockAt(NOW)
    const report = await learn({
      store,
      load: () => Promise.reject(new Error("Kalshi answered 503.")),
      viewer,
      playbook,
      clock,
      until: NOW + MINUTE,
    })
    expect(report).toEqual({
      steps: 0,
      state: "behind",
      problem: "Kalshi answered 503.",
    })
    expect(await takeLease(store, KALSHI_LEASE, NOW, NOW + 1)).not.toBeNull()
  })

  it("stops reading when its time is up", async () => {
    const store = blobLike()
    const waits: BarsLoader = (_request, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () =>
          reject(new Error("The request was stopped."))
        )
      })
    const report = await learn({
      store,
      load: waits,
      viewer,
      playbook,
      clock: clockAt(NOW),
      until: NOW + 30,
    })
    expect(report).toEqual({ steps: 0, state: "behind", problem: null })
  })
})
