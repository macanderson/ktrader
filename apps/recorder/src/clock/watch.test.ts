import { describe, expect, it } from "vitest"

import { MINUTE, SECOND } from "../format"
import { ClockWatch } from "./watch"
import type { Tracking } from "./watch"

const START = Date.UTC(2027, 0, 5, 12, 0)

function watch() {
  let passedMs = 0
  let setMs = 0
  let noticedMs = 0
  const now = (): number => START + passedMs + setMs
  /** What chronyd says. Null: nobody answers. */
  const chronyd: { says: Partial<Tracking> | null } = { says: {} }
  const lines: Record<string, unknown>[] = []
  const file = { isFull: false }
  const made = new ClockWatch(
    {
      ask: () =>
        chronyd.says
          ? Promise.resolve({
              offsetUs: -1.311,
              errorUs: 91.788,
              rootDelayUs: 129.766,
              rootDispersionUs: 26.905,
              source: "169.254.169.123",
              stratum: 2,
              synchronised: true,
              refTs: now() - 3 * SECOND,
              ...chronyd.says,
            })
          : Promise.reject(new Error("chronyd did not answer")),
      look: () => {
        const stepUs = (setMs - noticedMs) * 1_000
        noticedMs = setMs
        return {
          wallUs: now() * 1_000,
          monoUs: 5_000_000 + passedMs * 1_000,
          stepUs,
        }
      },
      after: () => 0,
    },
    (line) => {
      if (file.isFull) return false
      lines.push(line)
      return true
    }
  )
  return {
    watch: made,
    chronyd,
    lines,
    file,
    now,
    set: (ms: number): void => void (setMs += ms),
    /** Goes on by `ms` with four looks a second. */
    async pass(ms: number): Promise<void> {
      for (const end = passedMs + ms; passedMs < end;) {
        passedMs += 250
        made.tick()
        await new Promise((resolve) => setImmediate(resolve))
      }
    },
  }
}

describe("the clock on the tape", () => {
  it("is measured at the start and once a minute, with everything that is known", async () => {
    const test = watch()
    await test.watch.start()
    // Nobody watched before the first line, so it does not say that nobody set the clock.
    expect(test.watch.repeated()).toMatchObject({
      offsetUs: -1.311,
      stepUs: null,
    })
    await test.pass(3 * MINUTE)
    expect(test.lines).toHaveLength(3)
    expect(test.lines[0]).toEqual({
      wallUs: (START + MINUTE) * 1_000,
      monoUs: 65_000_000,
      offsetUs: -1.311,
      errorUs: 91.788,
      rootDelayUs: 129.766,
      rootDispersionUs: 26.905,
      source: "169.254.169.123",
      stratum: 2,
      synchronised: true,
      refTs: START + MINUTE - 3 * SECOND,
      stepUs: 0,
    })
    expect(test.watch.status()).toEqual({
      problems: [],
      health: {
        measuredTs: START + 3 * MINUTE,
        offsetUs: -1.311,
        errorUs: 91.788,
        source: "169.254.169.123",
        stratum: 2,
        synchronised: true,
        unknown: null,
        lastStep: null,
      },
    })
  })

  it("is unknown and never zero when nobody answers, and a problem after three minutes", async () => {
    const test = watch()
    await test.watch.start()
    test.chronyd.says = null
    await test.pass(MINUTE)
    expect(test.lines[0]).toMatchObject({
      offsetUs: null,
      errorUs: null,
      synchronised: null,
      source: null,
      why: "chronyd did not answer",
    })
    expect(test.watch.status().problems).toEqual([])
    await test.pass(2 * MINUTE + SECOND)
    const { health, problems } = test.watch.status()
    // The last one that was known, which is old by now.
    expect(health).toMatchObject({
      measuredTs: START,
      offsetUs: -1.311,
      unknown: "chronyd did not answer",
    })
    expect(problems).toEqual([expect.stringContaining("more than 3 minutes")])
    test.chronyd.says = {}
    await test.pass(MINUTE)
    expect(test.watch.status().problems).toEqual([])
  })

  it("is unknown and a problem at once when chronyd follows no source", async () => {
    const test = watch()
    test.chronyd.says = {
      offsetUs: null,
      errorUs: null,
      synchronised: false,
      source: null,
      refTs: null,
    }
    await test.watch.start()
    expect(test.watch.repeated()).toMatchObject({
      offsetUs: null,
      synchronised: false,
      why: "chronyd follows no time source",
    })
    expect(test.watch.status().problems).toEqual([
      expect.stringContaining("follows no time source"),
    ])
  })

  it.each([6_000, -6_000])(
    "is a problem when it may be off by more than 10 ms, such as by %d us",
    async (offsetUs) => {
      const test = watch()
      test.chronyd.says = { offsetUs, errorUs: 3_900 }
      await test.watch.start()
      expect(test.watch.status().problems).toEqual([])
      test.chronyd.says = { offsetUs, errorUs: 4_100 }
      await test.pass(MINUTE)
      expect(test.watch.status().problems).toEqual([
        expect.stringContaining("more than 10 ms"),
      ])
    }
  )

  it.each([300, -300, -5_000])(
    "says at once that somebody set it by %d ms, and no offset until chronyd has looked again",
    async (by) => {
      const test = watch()
      await test.watch.start()
      await test.pass(10 * SECOND)
      const refTs = test.now() - 2 * SECOND
      test.chronyd.says = { refTs }
      test.set(by)
      await test.pass(SECOND)
      expect(test.lines).toMatchObject([
        { stepUs: by * 1_000, offsetUs: null, source: "169.254.169.123" },
      ])
      // The clock passes the time of that look once more after a step back. It is still the old one.
      await test.pass(9 * SECOND)
      expect(test.lines.map(({ offsetUs }) => offsetUs)).toEqual([null, null])
      const { health } = test.watch.status()
      expect(health.lastStep).toMatchObject({ stepUs: by * 1_000 })
      test.chronyd.says = { offsetUs: by * 1_000 }
      await test.pass(8 * SECOND)
      expect(test.lines).toHaveLength(3)
      expect(test.lines[2]).toMatchObject({ stepUs: 0, offsetUs: by * 1_000 })
      expect(test.watch.status().problems).toHaveLength(1)
    }
  )

  it("tells a step that came while nothing could be written in the next line", async () => {
    const test = watch()
    await test.watch.start()
    test.file.isFull = true
    test.set(50)
    await test.pass(SECOND)
    test.set(20)
    await test.pass(MINUTE)
    expect(test.lines).toEqual([])
    test.file.isFull = false
    await test.pass(2 * MINUTE)
    expect(test.lines).toMatchObject([{ stepUs: 70_000 }, { stepUs: 0 }])
  })

  it("tells a step that the health report saw first", async () => {
    const test = watch()
    await test.watch.start()
    test.set(50)
    expect(test.watch.status().health.lastStep).toMatchObject({
      stepUs: 50_000,
    })
    await test.pass(SECOND)
    expect(test.lines).toMatchObject([{ stepUs: 50_000 }])
  })

  it("tells a step once, and not again at the top of the next file", async () => {
    const test = watch()
    await test.watch.start()
    test.set(50)
    await test.pass(SECOND)
    expect(test.lines).toMatchObject([{ stepUs: 50_000 }])
    expect(test.watch.repeated()).toMatchObject({ stepUs: 0 })
  })
})
