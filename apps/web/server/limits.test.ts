import { memoryStore } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import {
  FORWARD_ADDRESS_HEADER,
  FORWARD_SECRET_HEADER,
  withForwardedAddress,
} from "./forwarded"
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

describe("the network address on our own server", () => {
  /** Made up. It opens nothing. */
  const SECRET = "a-made-up-secret-that-vercel-and-we-know"
  const BEHIND = { KTRADER_BALANCER: "on", KTRADER_FORWARD_SECRET: SECRET }
  const from = (
    headers: Record<string, string> | Headers,
    env: Record<string, string> = BEHIND
  ) => networkAddressOf(new Headers(headers), false, env)

  it("is the last one of the list, which the load balancer adds itself", () => {
    expect(from({ "x-forwarded-for": "192.0.2.7" })).toBe("192.0.2.7")
    expect(
      from({
        "x-forwarded-for": "198.51.100.1, 203.0.113.5 , 192.0.2.7",
        "x-real-ip": "198.51.100.1",
      })
    ).toBe("192.0.2.7")
    expect(from({ "x-forwarded-for": "10.0.0.1, 2001:db8:1:2::9" })).toBe(
      "2001:db8:1:2"
    )
  })

  it("is read without the port that the balancer can add", () => {
    expect(from({ "x-forwarded-for": "192.0.2.7:51234" })).toBe("192.0.2.7")
    expect(from({ "x-forwarded-for": "[2001:db8:1:2::9]:51234" })).toBe(
      "2001:db8:1:2"
    )
  })

  it("is one for all whose address cannot be read", () => {
    for (const list of ["", "192.0.2.7,", "192.0.2.7, somebody", "1.2.3:4"])
      expect(from({ "x-forwarded-for": list }), list).toBe("unknown")
    expect(from({ "x-real-ip": "192.0.2.7" })).toBe("unknown")
  })

  it("is one for everybody while no balancer is set", () => {
    const off: Record<string, string>[] = [{}, { KTRADER_BALANCER: "off" }]
    for (const env of off)
      expect(from({ "x-forwarded-for": "192.0.2.7" }, env)).toBe("here")
  })

  it("is the visitor's own when Vercel passes the request on", () => {
    const sent = withForwardedAddress(
      new Headers({ "x-forwarded-for": "203.0.113.5" }),
      "192.0.2.7",
      BEHIND
    )
    expect(from(sent)).toBe("192.0.2.7")
    expect(from(sent, { KTRADER_FORWARD_SECRET: SECRET })).toBe("192.0.2.7")
  })

  it("takes nobody's word without the right secret", () => {
    const claims = (secret: string) => ({
      [FORWARD_SECRET_HEADER]: secret,
      [FORWARD_ADDRESS_HEADER]: "198.51.100.1",
      "x-forwarded-for": "192.0.2.7",
    })
    for (const secret of ["", "wrong", `${SECRET}x`, SECRET.slice(1)])
      expect(from(claims(secret)), secret).toBe("192.0.2.7")
    // Without a secret of our own, or with one that could be guessed, none is right.
    expect(from(claims(SECRET), { KTRADER_BALANCER: "on" })).toBe("192.0.2.7")
    expect(
      from(claims("short"), {
        KTRADER_BALANCER: "on",
        KTRADER_FORWARD_SECRET: "short",
      })
    ).toBe("192.0.2.7")
    expect(from(claims(""), { KTRADER_FORWARD_SECRET: "" })).toBe("here")
  })

  it("goes by the balancer when what Vercel says is no address", () => {
    expect(
      from({
        [FORWARD_SECRET_HEADER]: SECRET,
        [FORWARD_ADDRESS_HEADER]: "somebody",
        "x-forwarded-for": "192.0.2.7",
      })
    ).toBe("192.0.2.7")
  })

  it("is not taken from a visitor who writes our headers to Vercel", () => {
    const visitor = new Headers({
      [FORWARD_SECRET_HEADER]: "guess",
      [FORWARD_ADDRESS_HEADER]: "198.51.100.1",
    })
    const none: Record<string, string>[] = [
      {},
      { KTRADER_FORWARD_SECRET: "short" },
    ]
    for (const env of none) {
      const sent = withForwardedAddress(visitor, "192.0.2.7", env)
      expect(sent.has(FORWARD_SECRET_HEADER)).toBe(false)
      expect(sent.has(FORWARD_ADDRESS_HEADER)).toBe(false)
    }
    const sent = withForwardedAddress(visitor, "192.0.2.7", BEHIND)
    expect(sent.get(FORWARD_ADDRESS_HEADER)).toBe("192.0.2.7")
  })
})
