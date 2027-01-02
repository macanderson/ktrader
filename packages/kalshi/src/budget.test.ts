import { describe, expect, it, vi } from "vitest"

import { createBudget, wait } from "./budget"

/** A clock that only moves when someone sleeps. */
function clock() {
  let ts = 0
  const slept: number[] = []
  return {
    slept,
    now: () => ts,
    advance: (ms: number) => (ts += ms),
    sleep: (ms: number, signal?: AbortSignal) => {
      signal?.throwIfAborted()
      slept.push(ms)
      ts += ms
      return Promise.resolve()
    },
  }
}

describe("createBudget", () => {
  it("lets a burst through, then holds the pace", async () => {
    const time = clock()
    const budget = createBudget({ capacity: 100, perSecond: 50, ...time })
    await budget.take(60)
    await budget.take(40)
    expect(time.slept).toEqual([])
    await budget.take(10)
    expect(time.slept).toEqual([200])
    await budget.take(100)
    expect(time.slept).toEqual([200, 2_000])
  })

  it("goes by the pace of the moment when that changes", async () => {
    const time = clock()
    let perSecond = 50
    const budget = createBudget({
      capacity: 100,
      perSecond: 1,
      perSecondNow: () => perSecond,
      ...time,
    })
    await budget.take(100)
    await budget.take(100)
    expect(time.slept).toEqual([2_000])
    perSecond = 200
    await budget.take(100)
    expect(time.slept).toEqual([2_000, 500])
  })

  it("holds savings back that are larger than what may go out at once", async () => {
    const time = clock()
    const budget = createBudget({
      capacity: 600,
      perSecond: 10,
      burst: { capacity: 200, perSecond: 100 },
      ...time,
    })
    const sentAt: number[] = []
    const send = () =>
      budget.take(100).then(() => {
        sentAt.push(time.now())
      })
    await Promise.all(Array.from({ length: 6 }, send))
    expect(sentAt).toEqual([0, 0, 1_000, 2_000, 3_000, 4_000])
    // The savings are spent but for what four seconds brought. From here on the pace holds.
    await send()
    expect(time.now()).toBe(10_000)
  })

  it("takes the whole cost out of the savings, also when it is more than may go out at once", async () => {
    const time = clock()
    const budget = createBudget({
      capacity: 600,
      perSecond: 10,
      burst: { capacity: 200, perSecond: 100 },
      ...time,
    })
    await budget.take(500)
    expect(time.now()).toBe(0)
    // 100 are left of the savings, so 100 more have to come in at 10 a second.
    await budget.take(200)
    expect(time.now()).toBe(10_000)
  })

  it("never saves up more than the bucket holds", async () => {
    const time = clock()
    const budget = createBudget({ capacity: 100, perSecond: 50, ...time })
    await budget.take(100)
    time.advance(60_000)
    await budget.take(100)
    await budget.take(50)
    expect(time.slept).toEqual([1_000])
  })

  it("never spends faster than the pace, however requests arrive", async () => {
    const time = clock()
    const budget = createBudget({ capacity: 100, perSecond: 50, ...time })
    const costs = Array.from({ length: 200 }, (_, i) => 1 + ((i * 7) % 100))
    await Promise.all(costs.map((cost) => budget.take(cost)))
    const spent = costs.reduce((sum, cost) => sum + cost, 0)
    expect(spent).toBeLessThanOrEqual(100 + (time.now() / 1_000) * 50)
    expect(time.now()).toBeLessThan(((spent - 100) / 50) * 1_000 + 1_000)
  })

  it("serves callers in order, and someone giving up does not block the rest", async () => {
    const time = clock()
    const budget = createBudget({ capacity: 10, perSecond: 10, ...time })
    const order: string[] = []
    const gone = new AbortController()
    gone.abort(new Error("no longer needed"))
    const results = await Promise.allSettled([
      budget.take(10).then(() => order.push("first")),
      budget.take(10, gone.signal).then(() => order.push("gone")),
      budget.take(10).then(() => order.push("third")),
    ])
    expect(order).toEqual(["first", "third"])
    expect(results[1]).toMatchObject({
      status: "rejected",
      reason: new Error("no longer needed"),
    })
    // The one that left took nothing with it.
    expect(time.now()).toBe(1_000)
  })

  it("lets someone who gives up go at once, also from the middle of the line", async () => {
    vi.useFakeTimers()
    try {
      const budget = createBudget({ capacity: 10, perSecond: 1 })
      await budget.take(10)
      const first = budget.take(10)
      const leaving = new AbortController()
      let left = false
      const second = budget.take(10, leaving.signal).catch(() => {
        left = true
      })
      await vi.advanceTimersByTimeAsync(1_000)
      leaving.abort(new Error("no longer needed"))
      await vi.advanceTimersByTimeAsync(0)
      expect(left).toBe(true)
      await vi.runAllTimersAsync()
      await Promise.all([first, second])
    } finally {
      vi.useRealTimers()
    }
  })

  it("does not let a small request overtake a big one that waits", async () => {
    const time = clock()
    const budget = createBudget({ capacity: 10, perSecond: 10, ...time })
    const order: string[] = []
    await budget.take(8)
    await Promise.all([
      budget.take(10).then(() => order.push("big")),
      budget.take(1).then(() => order.push("small")),
    ])
    expect(order).toEqual(["big", "small"])
  })

  it("takes nothing for someone who has already given up", async () => {
    const time = clock()
    const budget = createBudget({ capacity: 10, perSecond: 10, ...time })
    await expect(budget.take(10, AbortSignal.abort())).rejects.toThrow()
    await budget.take(10)
    expect(time.slept).toEqual([])
  })

  it("believes Kalshi when it says fewer are left, and only then", async () => {
    const time = clock()
    const budget = createBudget({ capacity: 100, perSecond: 50, ...time })
    await budget.take(60)
    budget.correct(500)
    await budget.take(50)
    expect(time.slept).toEqual([200])
    // Refused. The second before that no longer counts.
    time.advance(1_000)
    budget.correct(0)
    await budget.take(50)
    expect(time.slept).toEqual([200, 1_000])
  })

  it("gives to whoever can do without only what the others do not need", async () => {
    const time = clock()
    const budget = createBudget({ capacity: 100, perSecond: 50, ...time })
    expect(budget.tryTake(10, 50)).toBe(true)
    await budget.take(40)
    // 50 are left, and 10 less would be too few.
    expect(budget.tryTake(10, 50)).toBe(false)
    time.advance(200)
    expect(budget.tryTake(10, 50)).toBe(true)
    const served = budget.take(10)
    expect(budget.tryTake(1, 0)).toBe(false)
    await served
    expect(budget.tryTake(1, 0)).toBe(true)
    expect(time.slept).toEqual([])
  })

  it("goes on at the same pace when the computer's clock is set back", async () => {
    const time = clock()
    const budget = createBudget({ capacity: 100, perSecond: 50, ...time })
    await budget.take(100)
    time.advance(-3_600_000)
    await budget.take(50)
    expect(time.slept).toEqual([1_000])
  })

  it("does not wait for ever for more than the bucket holds", async () => {
    const time = clock()
    const budget = createBudget({ capacity: 50, perSecond: 50, ...time })
    await budget.take(200)
    expect(time.slept).toEqual([])
  })

  it("makes the next request wait for what one took beyond the bucket", async () => {
    const time = clock()
    const budget = createBudget({ capacity: 50, perSecond: 50, ...time })
    await budget.take(200)
    // 150 tokens are owed, and this one wants 50.
    await budget.take(50)
    expect(time.now()).toBe(4_000)
  })

  it("counts all of a request against what may go out at once, also when it is more", async () => {
    const time = clock()
    const budget = createBudget({
      capacity: 600,
      perSecond: 10,
      burst: { capacity: 200, perSecond: 100 },
      ...time,
    })
    await budget.take(500)
    expect(time.now()).toBe(0)
    // 300 more than may go out at once are gone, and this one wants 100. Both come in at 100 a second.
    await budget.take(100)
    expect(time.now()).toBe(4_000)
  })
})

describe("wait", () => {
  it("ends early when it is called off", async () => {
    const stop = new AbortController()
    const waiting = wait(60_000, stop.signal)
    stop.abort(new Error("called off"))
    await expect(waiting).rejects.toThrow("called off")
    await expect(wait(60_000, stop.signal)).rejects.toThrow("called off")
    await expect(wait(1)).resolves.toBeUndefined()
  })
})
