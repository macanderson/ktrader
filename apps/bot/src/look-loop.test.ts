/** When a trader looks: at once after an event, at the exact end of a turn, and never twice at a time. */
import type { LiveEvent } from "@ktrader/core"
import type { Pace } from "@ktrader/core/rule"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { describe, expect, it } from "vitest"

import {
  FollowedMarkets,
  LOOK_EVERY_MS,
  lookLoop,
  seriesAtChanges,
} from "./look-loop"
import { market, OPEN } from "./testing/bench"

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done))
}

function loopWith(nextTurn: (ts: number) => number | null = () => null) {
  const step = new StepClock(OPEN)
  const looks: number[] = []
  const state = { isOver: false, running: 0, most: 0, takesMs: 0, setMs: 0 }
  const loop = lookLoop({
    // The timers run on whatever somebody sets the clock to.
    clock: { now: () => step.now() + state.setMs, ...step.timers },
    async look(now) {
      looks.push(now - OPEN)
      state.running += 1
      state.most = Math.max(state.most, state.running)
      if (state.takesMs > 0)
        await new Promise<void>((done) =>
          step.timers.after(state.takesMs, done)
        )
      state.running -= 1
    },
    isOver: () => state.isOver,
    nextTurn,
  })
  const ended = loop.run()
  return {
    loop,
    looks,
    state,
    ended,
    step,
    pass: async (ms: number): Promise<void> => {
      await settle()
      for (let i = 0; i < ms; i++) {
        step.runUntil(step.now() + 1)
        await settle()
      }
    },
  }
}

describe("the look loop", () => {
  it("looks every quarter of a second while nothing happens", async () => {
    const { looks, pass } = loopWith()
    await pass(3 * LOOK_EVERY_MS)
    expect(looks).toEqual([0, 250, 500, 750])
  })

  it("looks at the very moment of an event", async () => {
    const { loop, looks, pass } = loopWith()
    await pass(100)
    loop.wake()
    await pass(0)
    expect(looks).toEqual([0, 100])
    // The net counts from there.
    await pass(LOOK_EVERY_MS)
    expect(looks).toEqual([0, 100, 350])
  })

  it("looks at once after an event also when the one before came together with the net", async () => {
    const { loop, looks, step } = loopWith()
    await settle()
    step.runUntil(OPEN + LOOK_EVERY_MS - 1)
    loop.wake()
    // The timer of the net comes before what `wake` put off to the end of the moment.
    step.runUntil(OPEN + LOOK_EVERY_MS)
    await settle()
    step.runUntil(OPEN + 300)
    loop.wake()
    await settle()
    expect(looks).toEqual([0, 250, 300])
  })

  it("makes one look of a burst", async () => {
    const { loop, looks, pass } = loopWith()
    await pass(100)
    for (let i = 0; i < 500; i++) loop.wake()
    await pass(1)
    expect(looks).toEqual([0, 100])
    // What comes right after it is seen together, a moment later.
    for (let i = 0; i < 10; i++) {
      loop.wake()
      await pass(1)
    }
    await pass(30)
    expect(looks).toEqual([0, 100, 120])
  })

  it("never overlaps, and looks once more after what happened during a look", async () => {
    const { loop, looks, state, pass } = loopWith()
    state.takesMs = 60
    await pass(100)
    loop.wake()
    for (let i = 0; i < 50; i++) {
      await pass(1)
      loop.wake()
    }
    await pass(60)
    expect(looks).toEqual([0, 100, 160])
    expect(state.most).toBe(1)
  })

  it("tells when a look would have begun, and begins none", async () => {
    const { loop, looks, state, step, pass } = loopWith()
    const told: number[] = []
    const ask = (): void => {
      loop.wouldLook(() => told.push(step.now() - OPEN))
    }
    await pass(5)
    // Right after a look there is a short pause.
    ask()
    await pass(95)
    expect(told).toEqual([20])
    ask()
    await pass(0)
    expect(told).toEqual([20, 100])
    await pass(150)
    expect(looks).toEqual([0, 250])
    // During a look the next one has to wait for its end.
    state.takesMs = 60
    await pass(250)
    ask()
    await pass(60)
    expect(told).toEqual([20, 100, 560])
    expect(looks).toEqual([0, 250, 500])
  })

  it("takes the look that begins anyway for the one that a price would have got", async () => {
    const { loop, looks, state, step, pass } = loopWith()
    const told: number[] = []
    const ask = (): void => {
      loop.wouldLook(() => told.push(step.now() - OPEN))
    }
    await pass(5)
    ask()
    loop.wake()
    state.takesMs = 30
    await pass(20)
    expect(looks).toEqual([0, 20])
    expect(told).toEqual([20])
    // What is left over from the pause before answers nobody too early.
    ask()
    await pass(24)
    expect(told).toEqual([20])
    await pass(1)
    expect(told).toEqual([20, 50])
  })

  it("looks at the exact end of a turn", async () => {
    const { looks, pass } = loopWith((ts) =>
      ts < OPEN + 333 ? OPEN + 333 : null
    )
    await pass(400)
    expect(looks).toEqual([0, 250, 333])
  })

  it.each([
    ["back", -600_000],
    ["ahead", 600_000],
  ])(
    "goes on when the clock is set %s by ten minutes during a look",
    async (_way, setMs) => {
      const { looks, state, pass } = loopWith()
      state.takesMs = 10
      await pass(LOOK_EVERY_MS + 5)
      expect(state.running).toBe(1)
      state.setMs = setMs
      await pass(1_000)
      expect(looks.length).toBeGreaterThanOrEqual(5)
    }
  )

  it("ends when the trader is gone", async () => {
    const { ended, state, pass } = loopWith()
    await pass(10)
    state.isOver = true
    await pass(LOOK_EVERY_MS)
    await ended
  })
})

describe("the followed markets", () => {
  const spec = market({ seriesTicker: "ONE" })
  const followed = new FollowedMarkets()
  followed.hear({ type: "markets", markets: [spec] })
  const quotes = (ticker: string): LiveEvent => ({
    type: "quotes",
    quotes: [
      { ticker, ts: OPEN, bid: 1, bidQty: 1, ask: 2, askQty: 1, last: null },
    ],
  })

  it("tell which events are worth a look", () => {
    const one = new Set(["ONE"])
    expect(followed.isAbout(quotes(spec.ticker), one)).toBe(true)
    expect(followed.isAbout(quotes("OTHER"), one)).toBe(false)
    expect(followed.isAbout(quotes(spec.ticker), new Set(["TWO"]))).toBe(false)
    expect(followed.isAbout(quotes(spec.ticker), new Set())).toBe(false)
    expect(followed.isAbout({ type: "health", feeds: [] }, one)).toBe(false)
  })

  it("know the end of the next turn, counted back from the close", () => {
    const every = (series: string, seconds?: number) => [
      { rule: { every: seconds }, markets: [{ series }] },
    ]
    const at = spec.closeTs - 120_000
    expect(followed.nextTurn(every("ONE", 60), at - 1)).toBe(at)
    expect(followed.nextTurn(every("ONE", 60), at)).toBe(at + 60_000)
    expect(followed.nextTurn(every("ONE"), at)).toBeNull()
    expect(followed.nextTurn(every("TWO", 60), at)).toBeNull()
    expect(followed.nextTurn(every("ONE", 60), spec.closeTs)).toBeNull()
  })
  it("are forgotten a minute after they closed", () => {
    const own = new FollowedMarkets()
    own.hear({ type: "markets", markets: [spec] })
    const one = new Set(["ONE"])
    own.forget(spec.closeTs + 60_000)
    expect(own.isAbout(quotes(spec.ticker), one)).toBe(true)
    own.forget(spec.closeTs + 60_001)
    expect(own.isAbout(quotes(spec.ticker), one)).toBe(false)
  })
})

it("only a rule with a pace at every change has its series woken by every change", () => {
  const leg = (series: string, pace?: Pace) => ({
    rule: { pace },
    markets: [{ series }],
  })
  const turns: Pace = { entries: "turn", exits: "turn", perMinute: 20 }
  expect([
    ...seriesAtChanges([
      leg("NONE"),
      leg("TURNS", turns),
      leg("ENTRIES", { ...turns, entries: "change" }),
      leg("EXITS", { ...turns, exits: "change" }),
    ]),
  ]).toEqual(["ENTRIES", "EXITS"])
})
