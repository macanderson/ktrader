import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { describe, expect, it } from "vitest"

import { kalshiClock, timePassed } from "./clock"

const NOON = Date.UTC(2026, 11, 30, 12)
const MINUTE = 60_000

/** A computer that a test lets run, sleep and set. Every number is in milliseconds. */
function computer() {
  const clock = new StepClock(NOON)
  let set = 0
  let slept = 0
  /** `ran` has parts of a millisecond, as the real one does. */
  const ran = (): number => clock.now() - NOON + 1_000.4
  const wall = { ...clock.timers, now: () => clock.now() + slept + set }
  return {
    wall,
    passed: timePassed({
      wall: wall.now,
      ran,
      // Tenths of a second are enough to see that nobody relies on this one.
      up: () => Math.floor((ran() + slept) / 100) * 100,
    }),
    pass: (ms: number): void => {
      clock.runUntil(clock.now() + ms)
    },
    sleep: (ms: number): void => {
      slept += ms
    },
    set: (ms: number): void => {
      set += ms
    },
    /** What a clock that was always right shows. */
    truth: (): number => clock.now() + slept,
  }
}

describe("the time that passes", () => {
  it("does not care what somebody sets the computer's clock to", () => {
    const { passed, pass, set } = computer()
    const start = passed()
    for (const ms of [10 * MINUTE, -30 * MINUTE, 100, -100, 700]) {
      set(ms)
      pass(1_000)
    }
    expect(passed() - start).toBeCloseTo(5_000)
  })

  it("counts the time that the computer slept, exactly when its clock is right after it", () => {
    const { passed, pass, sleep, set } = computer()
    const start = passed()
    pass(500)
    passed()
    sleep(90_123)
    expect(passed() - start).toBeCloseTo(90_623)
    // Somebody sets the clock while it sleeps: then only the rough count is left.
    sleep(60_000)
    set(10 * MINUTE)
    expect(Math.abs(passed() - start - 150_623)).toBeLessThan(200)
    pass(5_000)
    expect(Math.abs(passed() - start - 155_623)).toBeLessThan(200)
  })
})

/** @param offMs How far the computer's clock is ahead of the truth from the beginning. */
function setUp(offMs = 0) {
  const machine = computer()
  machine.set(offMs)
  return { ...machine, clock: kalshiClock(machine.wall, machine.passed) }
}

const unwitnessed = setUp

describe("the bot's clock before Kalshi's time is known", () => {
  it("is the computer's, and follows it when somebody sets it", () => {
    const { clock, wall, pass, set } = setUp()
    for (const ms of [0, 10 * MINUTE, -20 * MINUTE]) {
      set(ms)
      pass(1_000)
      expect(clock.now()).toBe(wall.now())
      expect(clock.gapMs()).toBe(0)
    }
  })

  it("stands still for a small step back", () => {
    const { clock, wall, pass, set } = setUp()
    pass(1_000)
    const before = clock.now()
    set(-1_500)
    pass(500)
    expect(clock.now()).toBe(before)
    pass(1_500)
    expect(clock.now()).toBe(wall.now())
  })

  it("lets nobody wait for longer than asked", async () => {
    const { clock, pass } = setUp()
    let isDone = false
    const waited = clock.known(5_000).then(() => (isDone = true))
    pass(4_999)
    await Promise.resolve()
    expect(isDone).toBe(false)
    pass(1)
    await waited
    expect(isDone).toBe(true)
  })
})

describe("the first measurement of a process", () => {
  const HOUR = 60 * MINUTE
  /** An answer over REST that says how far the clocks are apart, to the second. */
  const answer = ({ clock }: ReturnType<typeof setUp>, ms: number): void => {
    clock.measure.witness(ms - 400, ms + 700)
  }

  it.each([-5_000, -300, 0, 300, 5_000])(
    "is followed at once when it is %i ms off the computer's clock, whatever REST says",
    (ms) => {
      const test = setUp()
      answer(test, HOUR)
      test.clock.measure.set(ms)
      expect(test.clock.now()).toBe(NOON + ms)
    }
  )

  it.each([-HOUR, -6_000, 6_000, HOUR])(
    "is followed at once when it is %i ms off and REST says the same, whichever comes first",
    async (ms) => {
      for (const isFirst of [true, false]) {
        const test = setUp()
        const { clock } = test
        const known = clock.known(5_000)
        if (isFirst) answer(test, ms)
        clock.measure.set(ms)
        if (!isFirst) {
          expect(clock.now()).toBe(NOON)
          expect(clock.measure.ahead()).toBeNull()
          answer(test, ms)
        }
        expect(clock.now()).toBe(NOON + ms)
        // No time has passed.
        await known
      }
    }
  )

  it("is never followed while REST and the computer's clock both contradict it", async () => {
    const test = setUp()
    const { clock, pass, truth } = test
    let isKnown = false
    void clock.known(5_000).then(() => (isKnown = true))
    clock.measure.set(HOUR)
    answer(test, 0)
    for (let second = 0; second < 60; second++) {
      pass(1_000)
      clock.measure.set(HOUR)
      expect(clock.now()).toBe(truth())
      await Promise.resolve()
      // Nothing better will come, so nobody waits for longer than asked.
      expect(isKnown).toBe(second >= 4)
      // The connection hears that the computer's clock counts.
      expect(clock.measure.ahead()).toBe(0)
    }
    // A second connection says otherwise, and from then on the first one is an odd one like any other.
    clock.measure.set(40)
    clock.measure.set(HOUR)
    expect(clock.now()).toBe(truth() + 40)
  })

  it.each([
    { ms: -10_000, doubt: 10_000 },
    { ms: -6_350, doubt: 1_500 },
    { ms: 6_000, doubt: 5_000 },
    // REST is less than five seconds from both, and nearer to the computer's clock.
    { ms: -5_300, doubt: 0 },
    { ms: 5_600, doubt: 90 },
  ])(
    "is never followed with $ms ms and a doubt of $doubt ms while REST is nearer to the computer's clock",
    ({ ms, doubt }) => {
      for (const isFirst of [true, false]) {
        const test = setUp()
        const { clock, pass, truth } = test
        if (isFirst) answer(test, 0)
        clock.measure.set(ms, doubt)
        if (!isFirst) answer(test, 0)
        for (let second = 0; second < 700; second++) {
          expect(clock.now()).toBe(truth())
          pass(1_000)
          clock.measure.set(ms, doubt)
        }
      }
    }
  )

  it.each([
    { ms: -6_000, doubt: 3_000, truly: -9_000 },
    { ms: -20_000, doubt: 40_000, truly: -60_000 },
    { ms: 6_000, doubt: 3_000, truly: 9_000 },
    { ms: 20_000, doubt: 40_000, truly: 60_000 },
    // REST is less than five seconds from both, and nearer to the measurement.
    { ms: -5_300, doubt: 0, truly: -5_300 },
  ])(
    "is followed at once with $ms ms and a doubt of $doubt ms when REST says $truly ms",
    ({ ms, doubt, truly }) => {
      const test = setUp()
      answer(test, truly)
      test.clock.measure.set(ms, doubt)
      expect(test.clock.now()).toBe(NOON + ms)
    }
  )

  it("is not followed as the wait of its messages gets shorter, until next to nothing is left of it", () => {
    const test = setUp()
    const { clock, pass, truth } = test
    answer(test, 0)
    for (let ms = -8_000; ms < -250; ms += 50) {
      clock.measure.set(ms, 60)
      expect(clock.now()).toBe(truth())
      pass(100)
    }
    clock.measure.set(-200, 60)
    expect(clock.measure.ahead()).toBe(-200)
  })

  it("gives way to one that is right on a computer whose clock is seconds off", () => {
    const test = setUp()
    answer(test, -3_000)
    // This line waits for six seconds more, and the next one does not wait.
    test.clock.measure.set(-9_000, 60)
    expect(test.clock.measure.ahead()).toBe(0)
    test.clock.measure.set(-3_000, 60)
    expect(test.clock.measure.ahead()).toBe(-3_000)
  })

  it("keeps the time that REST has backed when somebody sets the computer's clock", () => {
    const test = setUp()
    const { clock, pass, set, truth, wall } = test
    answer(test, 0)
    clock.measure.set(-8_000)
    set(HOUR)
    for (let second = 0; second < 60; second++) {
      pass(1_000)
      clock.measure.set(-8_000)
      expect(clock.now()).toBe(truth())
      expect(clock.gapMs()).toBe(truth() - wall.now())
    }
  })

  it("is followed after all when REST only backed the computer's clock with an old answer", () => {
    const test = setUp()
    const { clock, truth } = test
    answer(test, 0)
    clock.measure.set(MINUTE)
    expect(clock.now()).toBe(truth())
    answer(test, MINUTE)
    expect(clock.now()).toBe(truth() + MINUTE)
  })

  it.each(["no answer", "an answer that agrees with neither clock"])(
    "is followed after ten seconds with %s",
    (words) => {
      const test = setUp()
      const { clock, pass, truth } = test
      if (words !== "no answer") answer(test, -HOUR)
      for (let second = 0; second < 10; second++) {
        clock.measure.set(8_000)
        expect(clock.now()).toBe(truth())
        pass(1_000)
      }
      clock.measure.set(8_000)
      expect(clock.now()).toBe(truth() + 8_000)
    }
  )

  it("lets those wait who asked for the time, until it is followed", async () => {
    const { clock, pass, truth } = setUp()
    let isKnown = false
    const known = clock.known(5_000).then(() => (isKnown = true))
    pass(3_000)
    clock.measure.set(MINUTE)
    pass(9_900)
    await Promise.resolve()
    expect(isKnown).toBe(false)
    expect(clock.now()).toBe(truth())
    // It said so once and nothing since, as a line that Kalshi refused does.
    pass(200)
    await known
    expect(clock.now()).toBe(truth() + MINUTE)
  })

  it("goes by the answer that puts Kalshi's clock furthest ahead, because one out of a cache is old", () => {
    const test = setUp()
    answer(test, MINUTE)
    answer(test, 0)
    test.clock.measure.set(MINUTE)
    expect(test.clock.now()).toBe(NOON + MINUTE)
  })

  it("is the only one that REST has a say in", () => {
    const test = setUp()
    test.clock.measure.set(0)
    answer(test, HOUR)
    test.clock.measure.set(HOUR)
    expect(test.clock.now()).toBe(NOON)
  })
})

describe("the bot's clock once Kalshi's time is known", () => {
  /** REST bears witness to what the first connection says. */
  const setUp = (offMs = 0): ReturnType<typeof unwitnessed> => {
    const test = unwitnessed(offMs)
    const { measure } = test.clock
    const { set } = measure
    measure.set = (ms, doubtMs) => {
      measure.witness(ms - 400, ms + 700)
      set(ms, doubtMs)
    }
    return test
  }

  it.each([-10 * MINUTE, -2_000, 0, 2_000, 10 * MINUTE])(
    "shows it on a computer whose clock is %i ms off",
    async (offMs) => {
      const { clock, wall, pass, set, truth } = setUp()
      set(offMs)
      const known = clock.known(5_000)
      clock.measure.set(truth() - clock.measure.base())
      await known
      await clock.known(5_000)
      pass(5_000)
      expect(clock.now()).toBe(truth())
      expect(clock.gapMs()).toBe(truth() - wall.now())
    }
  )

  it("does not move when somebody sets the computer's clock, and never goes back", () => {
    const { clock, pass, set, truth, wall } = setUp()
    clock.measure.set(0)
    // The last one puts it right again.
    for (const ms of [-10 * MINUTE, 40 * MINUTE, -3_000, -(27 * MINUTE)]) {
      const before = clock.now()
      set(ms)
      expect(clock.now()).toBe(before)
      pass(20)
      expect(Math.abs(clock.now() - truth())).toBeLessThanOrEqual(1)
      expect(clock.gapMs()).toBe(clock.now() - wall.now())
    }
  })

  it("follows the small corrections that a computer with the right time makes all day", () => {
    const { clock, pass, set, wall } = setUp()
    clock.measure.set(0)
    for (let step = 0; step < 100; step++) {
      set(step % 3 === 0 ? -20 : 15)
      pass(1_000)
      expect(clock.now()).toBe(wall.now())
    }
  })

  it("goes on by as much as the computer slept, so that a lease of before the sleep has run out", () => {
    const { clock, pass, sleep, truth } = setUp()
    clock.measure.set(0)
    pass(1_000)
    clock.now()
    sleep(120_000)
    expect(clock.now()).toBe(truth())
  })

  it("stands still for a small correction and goes back for a large one, which every part of the bot hears of", () => {
    const { clock, pass } = setUp()
    clock.measure.set(1_500)
    expect(clock.now()).toBe(NOON + 1_500)
    clock.measure.set(1_460)
    pass(30)
    expect(clock.now()).toBe(NOON + 1_500)
    pass(30)
    expect(clock.now()).toBe(NOON + 1_520)
    clock.measure.set(-1_000)
    expect(clock.now()).toBe(NOON + 60 - 1_000)
  })

  it.each([
    { first: 0, other: 60 * MINUTE },
    { first: 60 * MINUTE, other: 0 },
  ])(
    "does not go back and forth between two connections that differ: $first and $other",
    ({ first, other }) => {
      const { clock, pass, truth } = setUp()
      const { measure } = clock
      measure.set(first)
      measure.set(other)
      // The computer's clock is right, so the connection that agrees with it is.
      for (let n = 0; n < 600; n++) {
        pass(100)
        measure.set(n % 2 === 0 ? first : other)
        expect(clock.now()).toBe(truth())
      }
    }
  )

  it("follows a connection that says something else once nobody has said the same as before for ten seconds", () => {
    const { clock, pass, truth } = setUp()
    const { measure } = clock
    measure.set(0)
    for (let second = 0; second < 10; second++) {
      measure.set(5_000)
      expect(clock.now()).toBe(truth())
      pass(1_000)
    }
    measure.set(5_000)
    expect(clock.now()).toBe(truth() + 5_000)
  })

  describe("when a connection says that Kalshi's clock is further back", () => {
    /** Somebody says `ms(second)` once a second, for so many seconds. How far the clock was off the truth at most. */
    function worst(
      { clock, pass, truth }: ReturnType<typeof setUp>,
      seconds: number,
      ms: (second: number) => number
    ): number {
      let most = 0
      for (let second = 1; second <= seconds; second++) {
        pass(1_000)
        clock.measure.set(ms(second), 60)
        most = Math.max(most, Math.abs(clock.now() - truth()))
      }
      return most
    }

    it.each([400, 5_000, 20_000])(
      "stays right for ten minutes, because messages that wait there for %i ms look like that",
      (waitsMs) => {
        const test = setUp()
        test.clock.measure.set(0, 60)
        expect(worst(test, 600, () => -waitsMs)).toBe(0)
        expect(worst(test, 1, () => 0)).toBe(0)
      }
    )

    it("does not go along with a wait that grows by a little with every new line", () => {
      const test = setUp()
      test.clock.measure.set(0, 60)
      expect(worst(test, 600, (second) => -300 - second * 20)).toBe(0)
    })

    it("believes it after that, so that a wrong time never stays for good", () => {
      const test = setUp()
      test.clock.measure.set(0, 60)
      worst(test, 602, () => -5_000)
      expect(test.clock.now()).toBe(test.truth() - 5_000)
      // And the right time is back at once.
      test.clock.measure.set(0, 60)
      expect(test.clock.now()).toBe(test.truth())
    })

    it("believes it at once when the computer's clock says the same", () => {
      const { clock, pass, truth } = setUp()
      clock.measure.set(8_000, 60)
      pass(1_000)
      clock.measure.set(200, 60)
      expect(clock.now()).toBe(truth() + 200)
    })

    it("does not take the computer's clock for a witness when that is far off itself", () => {
      const HOUR = 60 * MINUTE
      const test = setUp(-HOUR)
      test.clock.measure.set(HOUR, 60)
      expect(worst(test, 60, () => HOUR - 5_000)).toBe(0)
    })

    it("believes it at once within the doubt that the measure had which counts so far", () => {
      const { clock, pass, truth } = setUp(3_000)
      // The first line took long to open, so little was known.
      clock.measure.set(-1_500, 1_530)
      pass(1_000)
      clock.measure.set(-2_940, 90)
      pass(2_000)
      expect(clock.now()).toBe(truth() + 60)
    })
  })

  it("shows whole milliseconds, because every time that is saved has to be one", () => {
    const { clock } = setUp()
    clock.measure.set(2_000.4)
    expect(clock.now()).toBe(NOON + 2_000)
    expect(Number.isInteger(clock.measure.base())).toBe(true)
  })
})
