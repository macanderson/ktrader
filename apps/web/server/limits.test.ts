import { memoryStore } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { memoryLimiter, networkAddressOf, sharedLimiter } from "./limits"
import type { Limiter } from "./limits"

const MINUTE = 60_000

interface Bench {
  clock: { now: number }
  limiter: Limiter
}

function inMemory(): Bench {
  const clock = { now: MINUTE }
  return {
    clock,
    limiter: memoryLimiter({
      most: 3,
      withinMs: MINUTE,
      now: () => clock.now,
    }),
  }
}

function shared(store: DocumentStore = memoryStore()): Bench {
  const clock = { now: MINUTE }
  return {
    clock,
    limiter: sharedLimiter({
      name: "test",
      most: 3,
      withinMs: MINUTE,
      now: () => clock.now,
      store: () => store,
    }),
  }
}

const refusing: DocumentStore = {
  kind: "blob",
  read: () => Promise.reject(new Error("no answer")),
  write: () => Promise.reject(new Error("no answer")),
  compareAndSwap: () => Promise.reject(new Error("no answer")),
  list: () => Promise.reject(new Error("no answer")),
  remove: () => Promise.reject(new Error("no answer")),
}

describe.each<[string, () => Bench]>([
  ["in this process", inMemory],
  ["in the document store", shared],
  ["when the store does not answer", () => shared(refusing)],
])("counting %s", (_, open) => {
  it("lets so many through and says how long the next one waits", async () => {
    const { clock, limiter } = open()
    for (let tries = 0; tries < 3; tries++) {
      expect(await limiter.take("a")).toEqual({ ok: true })
      clock.now += 1_000
    }
    expect(await limiter.take("a")).toEqual({ ok: false, waitMs: 57_000 })
    // Being refused does not make the wait longer.
    clock.now += 57_000
    expect(await limiter.take("a")).toEqual({ ok: true })
    expect((await limiter.take("a")).ok).toBe(false)
  })

  it("counts everybody on their own", async () => {
    const { limiter } = open()
    for (let tries = 0; tries < 4; tries++) await limiter.take("a")
    expect((await limiter.take("a")).ok).toBe(false)
    expect((await limiter.take("b")).ok).toBe(true)
  })

  it("does not count a try that was given back", async () => {
    const { limiter } = open()
    for (let tries = 0; tries < 10; tries++) {
      expect((await limiter.take("a")).ok).toBe(true)
      await limiter.giveBack("a")
    }
  })
})

describe("the document store", () => {
  it("is what two servers count in together, also at the same moment", async () => {
    const store = memoryStore()
    const servers = [shared(store), shared(store)]
    const taken = await Promise.all(
      servers.flatMap(({ limiter }) => [
        limiter.take("a"),
        limiter.take("a"),
        limiter.take("a"),
      ])
    )
    expect(taken.filter(({ ok }) => ok)).toHaveLength(3)
  })

  it("holds no name, and forgets whoever has not tried lately", async () => {
    const store = memoryStore()
    const { clock, limiter } = shared(store)
    const text = async () => {
      const { documents } = await store.list("limits/test/")
      const all = await Promise.all(
        documents.map(async ({ name }) => (await store.read(name))?.body)
      )
      return all.map((body) => new TextDecoder().decode(body)).join("\n")
    }
    await limiter.take("192.0.2.7")
    expect(await text()).toContain(String(MINUTE))
    expect(await text()).not.toContain("192.0.2.7")
    clock.now += 2 * MINUTE
    await limiter.take("192.0.2.7")
    expect(await text()).not.toContain(`[${MINUTE}`)
  })
})

describe("the network address", () => {
  const from = (headers: Record<string, string>, onVercel = true) =>
    networkAddressOf(new Headers(headers), onVercel)

  it("is what Vercel says", () => {
    expect(from({ "x-real-ip": "192.0.2.7" })).toBe("192.0.2.7")
    expect(from({ "x-forwarded-for": "192.0.2.7, 198.51.100.1" })).toBe(
      "192.0.2.7"
    )
    expect(from({})).toBe("unknown")
  })

  it("is one for everybody where a visitor could write the header", () => {
    expect(from({ "x-real-ip": "192.0.2.7" }, false)).toBe("here")
    expect(from({ "x-forwarded-for": "192.0.2.8" }, false)).toBe("here")
  })

  it("is the same for a whole block of IPv6 addresses", () => {
    const home = from({ "x-real-ip": "2001:db8:1:2:3:4:5:6" })
    expect(home).toBe("2001:db8:1:2")
    expect(from({ "x-real-ip": "2001:DB8:0001:2::9" })).toBe(home)
    expect(from({ "x-real-ip": "2001:db8:1:3::9" })).not.toBe(home)
    expect(from({ "x-real-ip": "2001:db8::1" })).toBe("2001:db8:0:0")
    expect(from({ "x-real-ip": "::ffff:192.0.2.7" })).toBe("::ffff:192.0.2.7")
  })
})
