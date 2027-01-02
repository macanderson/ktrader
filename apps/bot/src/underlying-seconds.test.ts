/** Every second of an underlying's live price, once and in order, with made-up charts and clock. */
import type { LiveEventOf } from "@ktrader/core"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { fakeCharts, priceAt } from "@ktrader/live/testing/underlying-charts"
import type { FakeChartsRequest } from "@ktrader/live/testing/underlying-charts"
import { expect, it } from "vitest"

import { UnderlyingSeconds } from "./underlying-seconds"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
/** A Wednesday, 15:00:30 in New York. */
const NOW = Date.UTC(2027, 1, 3, 20, 0, 30)
const PAIR = "EURUSD"

function follow(charts: Partial<FakeChartsRequest> = {}) {
  const clock = new StepClock(NOW)
  const heard: LiveEventOf<"index">[] = []
  const lines: string[] = []
  const { rest, asked } = fakeCharts({ now: clock.now, since: 0, ...charts })
  const seconds = new UnderlyingSeconds({
    rest,
    clock: { now: clock.now, ...clock.timers },
    log: (_level, message) => lines.push(message),
    onIndex: (event) => heard.push(event),
  })
  return {
    ...{ seconds, heard, lines, asked },
    async wait(ms: number) {
      // A step at a time, so that each answer comes before the next request.
      const end = clock.now() + ms
      do {
        clock.runUntil(Math.min(end, clock.now() + SECOND))
        for (let i = 0; i < 5; i++)
          await new Promise((resolve) => setImmediate(resolve))
      } while (clock.now() < end)
    },
    times: () => heard.map(({ tick }) => tick.ts),
  }
}

/** The ends of the seconds after `from`, up to `to`. */
const ends = (from: number, to: number): number[] =>
  Array.from(
    { length: (to - from) / SECOND },
    (_, i) => from + (i + 1) * SECOND
  )

it("asks nobody for a coin, for an unknown name or for none", async () => {
  const one = follow()
  for (const id of [undefined, "BTC", "ETH", "nothing"]) one.seconds.want(id)
  await one.wait(5 * MINUTE)
  expect(one.asked).toEqual([])
  expect(one.heard).toEqual([])
})

it("sends every second once and in order, under the time at which it ended", async () => {
  const one = follow()
  one.seconds.want(PAIR)
  await one.wait(0)
  const first = one.heard[0]!
  expect(first).toEqual({
    ...{ type: "index", coin: PAIR },
    tick: {
      ...{ ts: first.tick.ts, value: priceAt(first.tick.ts - SECOND) },
      source: "official",
    },
  })
  // Whoever asks again changes nothing.
  one.seconds.want(PAIR)
  await one.wait(3 * MINUTE)
  const begin = first.tick.ts - SECOND
  expect(one.times()).toEqual(ends(begin, NOW + 2.5 * MINUTE))
  // One at the start, and one at each whole minute.
  expect(one.asked).toHaveLength(4)
})

it("leaves out a second that is missing, and does not send it later", async () => {
  const hole = NOW + MINUTE - 10 * SECOND
  let isThere = false
  const clock = new StepClock(NOW)
  const real = fakeCharts({ now: clock.now, since: 0 })
  const heard: number[] = []
  const seconds = new UnderlyingSeconds({
    rest: {
      async read(path, options) {
        const body = await real.rest.read(path, options)
        const { details } = body.live_data as {
          details: { timeseries: { t: number }[] }
        }
        if (!isThere)
          details.timeseries = details.timeseries.filter(
            ({ t }) => t + SECOND !== hole
          )
        return body
      },
    },
    clock: { now: clock.now, ...clock.timers },
    log: () => undefined,
    onIndex: ({ tick }) => heard.push(tick.ts),
  })
  seconds.want(PAIR)
  const step = async (to: number) => {
    clock.runUntil(to)
    for (let i = 0; i < 5; i++)
      await new Promise((resolve) => setImmediate(resolve))
  }
  await step(NOW)
  await step(NOW + 1.5 * MINUTE)
  isThere = true
  await step(NOW + 2.5 * MINUTE)
  seconds.stop()
  expect(heard).not.toContain(hole)
  expect(heard).toContain(hole + SECOND)
  expect(heard).toEqual([...new Set(heard)].sort((a, b) => a - b))
})

it("asks once more for the second in which the minute ended when the answer lacks it", async () => {
  let now = NOW
  const turn = NOW + 30 * SECOND
  // An answer at the turn is a second behind.
  const one = follow({ lacks: () => (now === turn ? HOUR : 0) })
  one.seconds.want(PAIR)
  await one.wait(29 * SECOND)
  const before = one.times().at(-1)
  now = turn
  await one.wait(SECOND)
  expect(one.times().at(-1)).toBe(before)
  now = turn + SECOND
  await one.wait(3 * SECOND)
  expect(one.times()).toContain(turn)
  expect(one.asked).toHaveLength(3)
})

it("sends no old price while there is no new one, and says once that it fails", async () => {
  let isDown = false
  const one = follow({
    instead: () => (isDown ? new Error("It is down") : undefined),
  })
  one.seconds.want(PAIR)
  await one.wait(0)
  const count = one.heard.length
  isDown = true
  await one.wait(5 * MINUTE)
  expect(one.heard).toHaveLength(count)
  expect(one.lines).toHaveLength(1)
  isDown = false
  await one.wait(MINUTE)
  expect(one.times()).toEqual([...new Set(one.times())].sort((a, b) => a - b))
  // The chart still had the time of the failure.
  expect(one.times().at(-1)).toBe(NOW + 5.5 * MINUTE)
  expect(one.lines.at(-1)).toContain("can be read again")
})

it("stops when it is told to, and when nobody has asked for a day", async () => {
  const one = follow()
  one.seconds.want(PAIR)
  await one.wait(0)
  one.seconds.stop()
  await one.wait(2 * MINUTE)
  expect(one.asked).toHaveLength(1)
})
