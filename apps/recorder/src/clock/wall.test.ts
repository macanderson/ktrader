import { describe, expect, it } from "vitest"

import { WallClock } from "./wall"

const WALL = 1_798_855_277_256_849
const MONO = 84_000_123_456

/** Two clocks that go on by 0.3 microseconds with every look at one of them. */
function clocks() {
  let passed = 0
  let set = 0
  const tick = (): number => (passed += 0.3)
  const wall = new WallClock({
    wallMs: () => Math.floor((WALL + set + tick()) / 1_000),
    monoUs: () => MONO + tick(),
  })
  return {
    wall,
    /** The true reading of the wall clock. */
    nowUs: () => WALL + set + passed,
    wait: (us: number): void => void (passed += us),
    set: (us: number): void => void (set += us),
  }
}

describe("the wall clock to the microsecond", () => {
  it("knows the time much finer than the system gives it", () => {
    const test = clocks()
    for (let i = 0; i < 20; i++) {
      test.wait(7_777)
      const reading = test.wall.look()
      expect(Math.abs(reading.wallUs - test.nowUs())).toBeLessThan(12)
      expect(reading.stepUs).toBe(0)
      const us = test.nowUs()
      const ms = Math.floor(us / 1_000)
      const after = test.wall.after(ms) ?? NaN
      expect(Math.abs(ms * 1_000 + after - us)).toBeLessThan(12)
    }
  })

  it.each([
    ["forward", 2_500],
    ["back", -40_000],
  ])("sees once that it was set %s", (_, by) => {
    const test = clocks()
    test.wait(250_000)
    test.wall.look()
    test.set(by)
    test.wait(100_000)
    // Before it was noticed, a time and its microseconds do not belong together.
    if (Math.abs(by) > 2_000)
      expect(test.wall.after(Math.floor(test.nowUs() / 1_000))).toBeUndefined()
    const reading = test.wall.look()
    expect(Math.abs(reading.stepUs - by)).toBeLessThan(25)
    expect(Math.abs(reading.wallUs - test.nowUs())).toBeLessThan(12)
    test.wait(250_000)
    expect(test.wall.look().stepUs).toBe(0)
  })

  it("sees a step below a millisecond after some looks, because one alone cannot tell", () => {
    const test = clocks()
    test.set(400)
    let stepUs = 0
    for (let i = 0; i < 40; i++) {
      test.wait(250_137)
      stepUs += test.wall.look().stepUs
    }
    expect(Math.abs(stepUs - 400)).toBeLessThan(25)
  })

  // The look that finds such a step can contradict the limits by next to nothing.
  it.each([200, -200])(
    "tells a step of %d microseconds whichever look finds it",
    (by) => {
      for (let phase = 0; phase < 20; phase++) {
        const test = clocks()
        test.wait(phase * 1_050)
        test.set(by)
        let stepUs = 0
        for (let i = 0; i < 60; i++) {
          test.wait(250_000 - Math.sign(by) * 37)
          stepUs += test.wall.look().stepUs
        }
        expect(Math.abs(stepUs - by), `phase ${phase}`).toBeLessThan(25)
      }
    }
  )

  it("knows the microseconds after a step that is too small to tell", () => {
    const test = clocks()
    test.set(40)
    for (let i = 0; i < 200; i++) {
      test.wait(250_037)
      const reading = test.wall.look()
      expect(reading.stepUs).toBe(0)
      expect(Math.abs(reading.wallUs - test.nowUs())).toBeLessThan(55)
    }
    expect(Math.abs(test.wall.look().wallUs - test.nowUs())).toBeLessThan(12)
  })
})
