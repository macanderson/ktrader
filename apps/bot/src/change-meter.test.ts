import { describe, expect, it } from "vitest"

import { ChangeMeter, threadLoad } from "./change-meter"

const MINUTE = 60_000

function setUp() {
  let at = 0
  let load = { busyMs: 0, cpuMs: 0, memory: 0 }
  const meter = new ChangeMeter({ steady: () => at, load: () => load })
  return {
    meter,
    pass: (ms: number): void => {
      at += ms
    },
    use: (next: typeof load): void => {
      load = next
    },
    /** What the minute that is under way came to. */
    ended: () => {
      at = MINUTE
      return meter.report(at)
    },
  }
}

describe("the meter of a bot", () => {
  it("says nothing before its first minute is over, and then that minute until the next is", () => {
    const { meter, pass } = setUp()
    expect(meter.report(0)).toBeNull()
    meter.hear()
    pass(MINUTE - 1)
    expect(meter.report(1)).toBeNull()
    pass(1)
    const first = meter.report(2)
    expect(first).toMatchObject({ sinceTs: 0, forMs: MINUTE, events: 1 })
    meter.hear()
    pass(30_000)
    expect(meter.report(3)).toBe(first)
    pass(30_000)
    expect(meter.report(4)).toMatchObject({ sinceTs: 2, events: 1 })
  })

  it("counts the events that one look answered together, and times the oldest of them", () => {
    const { meter, pass, ended } = setUp()
    meter.report(0)
    meter.hear()
    pass(4)
    for (let n = 0; n < 9; n++) meter.hear()
    pass(6)
    meter.begins()
    // One that comes during the look has to wait for the next one.
    meter.hear()
    pass(2)
    meter.decided([])
    pass(1)
    meter.begins()
    pass(1)
    meter.decided([])
    // A look by the clock alone answers nothing.
    meter.begins()
    meter.decided([])
    expect(ended()).toMatchObject({
      ...{ events: 11, looks: 3, joined: 9 },
      eventToDecision: { count: 2, middleMs: 4, slowMs: 12 },
    })
  })

  it("times each order from its own decision, and forgets those that never leave", () => {
    const { meter, pass, ended } = setUp()
    meter.report(0)
    meter.begins()
    meter.decided(["a", "b"])
    pass(3)
    meter.left("a")
    pass(2)
    meter.left("b")
    meter.left("b")
    meter.left("nobody knows it")
    for (let n = 0; n < 1_000; n++) meter.decided([`c${n}`])
    meter.left("c0")
    expect(ended()).toMatchObject({
      decisionToOrder: { count: 2, middleMs: 3, slowMs: 5 },
    })
  })

  it("does not time what came while no run was on", () => {
    const { meter, pass, ended } = setUp()
    meter.report(0)
    meter.hear()
    pass(5_000)
    meter.skipped()
    meter.hear()
    pass(1)
    meter.begins()
    meter.decided([])
    expect(ended()).toMatchObject({
      eventToDecision: { count: 1, middleMs: 1, slowMs: 1 },
    })
  })

  it("says what was held back, and the share of the thread and of the processors", () => {
    const { meter, use, ended } = setUp()
    meter.report(0)
    meter.capped()
    use({ busyMs: 15_000, cpuMs: 90_000, memory: 123 })
    expect(ended()).toMatchObject({
      ...{ capped: 1, threadBusy: 0.25, cpu: 1.5, memory: 123 },
    })
  })

  it("reads the thread's own numbers", () => {
    const { busyMs, cpuMs, memory } = threadLoad()
    expect(busyMs).toBeGreaterThanOrEqual(0)
    expect(cpuMs).toBeGreaterThan(0)
    expect(memory).toBeGreaterThan(1_000_000)
  })
})
