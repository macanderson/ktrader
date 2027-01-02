import { generateKeyPairSync } from "node:crypto"

import type { LiveEvent } from "@ktrader/core"
import { upDownOf } from "@ktrader/kalshi/coins"
import { createFactsFeed } from "@ktrader/kalshi/facts-feed"
import { NOON, testClock } from "@ktrader/kalshi/testing/markets"
import { MockExchange } from "@ktrader/kalshi/testing/mock-exchange"
import { afterEach, describe, expect, it, vi } from "vitest"

import { systemClock } from "./clock"
import { hubBudget, openHub, parseKey } from "./open-hub"
import type { ReadKey } from "./open-hub"
import { hourSpecs, windowSpec } from "./testing/specs"

const MINUTE = 60_000

const pem = generateKeyPairSync("ed25519")
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString()

describe("parseKey", () => {
  it("makes a saved key usable", () => {
    const { credentials, whyPolling } = parseKey({
      keyId: "id",
      privateKey: pem,
    })
    expect(credentials?.keyId).toBe("id")
    expect(whyPolling).toBeUndefined()
  })

  it("does without one", () => {
    const none = {
      credentials: null,
      whyPolling: "There is no API key, so prices are read every few seconds.",
    }
    expect(parseKey(null)).toEqual(none)
    expect(parseKey({ keyId: "", privateKey: " " })).toEqual(none)
  })

  it("says what is wrong with a key without showing any of it", () => {
    const damaged = pem.replace(/.{12}\n-----END/, "\n-----END")
    const broken = parseKey({ keyId: "my-key-id", privateKey: damaged })
    expect(broken.credentials).toBeNull()
    expect(broken.whyPolling).toBe(
      "The private key could not be read. Part of it may be missing. Until that is fixed, prices are read every few seconds."
    )
    const half = parseKey({ keyId: "", privateKey: pem })
    expect(half.credentials).toBeNull()
    expect(half.whyPolling).toContain("the key ID is missing")
    for (const { whyPolling } of [broken, half])
      for (const secret of ["my-key-id", ...pem.split("\n").slice(1, -2)])
        expect(whyPolling).not.toContain(secret)
  })
})

describe("a key that looks right and cannot be used", () => {
  const short = generateKeyPairSync("rsa", { modulusLength: 512 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString()

  it.each([
    ["an ID in the curly quotes of a text", "\u201cmy-key-id\u201d", pem],
    ["an ID with an invisible character", "my-key-id\u200b", pem],
    ["a private key that is too short to sign", "my-key-id", short],
  ])("does without %s, and says so", (_what, keyId, privateKey) => {
    const { credentials, whyPolling } = parseKey({ keyId, privateKey })
    expect(credentials).toBeNull()
    expect(whyPolling).toBe(
      "The API key cannot be used. Copy its ID and the private key again. Until that is fixed, prices are read every few seconds."
    )
  })
})

/** These wait for real sockets in real time, which takes longer on a busy machine. */
const SLOW = { timeout: 30_000 }

describe("openHub", SLOW, () => {
  const cleanups: (() => unknown)[] = []
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  })

  /** A window whose strike Kalshi does not tell yet, so the hub keeps asking for it. */
  const current = windowSpec(NOON)

  async function setup(key: (exchange: MockExchange) => ReadKey) {
    const { now } = testClock(NOON + 5 * MINUTE)
    const exchange = await MockExchange.start({ now })
    cleanups.push(() => exchange.stop())
    for (const spec of [
      current,
      windowSpec(NOON + 15 * MINUTE),
      ...hourSpecs({ closeTs: NOON + 60 * MINUTE, count: 10 }),
    ])
      exchange.floor.addMarket(spec)

    const signed: boolean[] = []
    const events: LiveEvent[] = []
    const hub = openHub({
      ...key(exchange),
      hosts: exchange.hosts,
      clock: { ...systemClock, now },
      fetch: (input, init) => {
        signed.push(new Headers(init?.headers).has("kalshi-access-key"))
        return fetch(input, init)
      },
    })
    cleanups.push(() => hub.stop())
    hub.on((event) => events.push(event))
    hub.start()

    /** Kalshi publishes the strike, and the hub finds it. */
    async function findStrike(): Promise<void> {
      const { ticker } = current
      exchange.floor.markets.set(ticker, { ...current, floorStrike: 60_000 })
      await eventually(() => {
        const lists = events.filter((event) => event.type === "markets")
        const spec = lists.at(-1)?.markets.find((one) => one.ticker === ticker)
        expect(spec?.floorStrike).toBe(60_000)
      })
    }
    const kalshi = () =>
      events
        .findLast((event) => event.type === "health")
        ?.feeds.find(({ id }) => id === "kalshi")
    return { exchange, signed, kalshi, findStrike }
  }
  const eventually = (check: () => void) =>
    vi.waitFor(check, { timeout: 20_000, interval: 20 })

  it("works without a key", async () => {
    const { exchange, signed, kalshi, findStrike } = await setup(() =>
      parseKey(null)
    )
    await eventually(() => expect(kalshi()?.state).toBe("delayed"))
    expect(kalshi()?.note).toContain("There is no API key")
    await findStrike()
    expect(signed).not.toContain(true)
    expect(exchange.connections).toBe(0)
  })

  it("signs its requests as soon as the key has proved good", async () => {
    const { signed, kalshi, findStrike } = await setup(({ credentials }) => ({
      credentials,
    }))
    expect(signed).not.toContain(true)
    await eventually(() => expect(kalshi()?.state).toBe("live"))
    await eventually(() => expect(signed.at(-1)).toBe(true))
    await findStrike()
  })

  it("puts the clock that it is given right", async () => {
    const { now } = testClock(NOON + 5 * MINUTE)
    const exchange = await MockExchange.start({ now })
    cleanups.push(() => exchange.stop())
    exchange.floor.addMarket(windowSpec(NOON))
    // Ten minutes ahead: Kalshi would refuse a key that signs by this clock.
    const base = (): number => now() + 10 * MINUTE
    let ahead = 0
    const clock = { ...systemClock, now: () => base() + ahead }
    const hub = openHub({
      credentials: exchange.credentials,
      hosts: exchange.hosts,
      clock,
      measure: { base, ahead: () => ahead || null, set: (ms) => (ahead = ms) },
    })
    cleanups.push(() => hub.stop())
    hub.start()
    // What is left is the time that the answer took on its way.
    await eventually(() =>
      expect(Math.abs(ahead + 10 * MINUTE)).toBeLessThan(MINUTE)
    )
  })

  it("opens another coin's feed with that coin's index and its own contracts", async () => {
    const ether = upDownOf("KXETH15M")
    if (!ether) throw new Error("Ether's series is not listed")
    const { now } = testClock(NOON + 5 * MINUTE)
    const exchange = await MockExchange.start({ now })
    cleanups.push(() => exchange.stop())
    const windows = [
      windowSpec(NOON, { floorStrike: 2_999 }, ether),
      windowSpec(NOON + 15 * MINUTE, {}, ether),
    ]
    for (const spec of [
      ...windows,
      // Bitcoin's contracts are there too, and are none of this hub's business.
      windowSpec(NOON, { floorStrike: 60_000 }),
      ...hourSpecs({ closeTs: NOON + 60 * MINUTE, count: 10 }),
    ])
      exchange.floor.addMarket(spec)

    const events: LiveEvent[] = []
    const hub = openHub({
      credentials: exchange.credentials,
      hosts: exchange.hosts,
      clock: { ...systemClock, now },
      of: ether,
    })
    cleanups.push(() => hub.stop())
    hub.on((event) => events.push(event))
    hub.start()

    const feed = (id: string) =>
      events
        .findLast((event) => event.type === "health")
        ?.feeds.find((one) => one.id === id)
    await eventually(() => expect(feed("kalshi")?.state).toBe("live"))
    await eventually(() => {
      const listed = events.findLast((event) => event.type === "markets")
      expect(listed?.markets.map(({ ticker }) => ticker)).toEqual(
        windows.map(({ ticker }) => ticker)
      )
    })

    // Bitcoin's index is not what this hub asked for, so Kalshi does not send it here.
    exchange.index(60_000.5)
    exchange.index(3_000.25, now(), "ETHUSD_RTI")
    await eventually(() => {
      const ticks = events.flatMap((event) =>
        event.type === "index" ? [event.tick] : []
      )
      expect(ticks.map(({ value, source }) => [value, source])).toEqual([
        [3_000.25, "official"],
      ])
    })
  })

  it("passes on what the variables hear, before the hub thins it out", async () => {
    const { now } = testClock(NOON + 5 * MINUTE)
    const exchange = await MockExchange.start({ now })
    cleanups.push(() => exchange.stop())
    exchange.floor.addMarket(windowSpec(NOON, { floorStrike: 60_000 }))
    const heard = new Set<string>()
    const hub = openHub({
      credentials: exchange.credentials,
      hosts: exchange.hosts,
      clock: { ...systemClock, now },
      onMarketEvent: ({ type }) => heard.add(type),
      factsFeed: createFactsFeed(),
    })
    cleanups.push(() => hub.stop())
    hub.start()
    await eventually(() => expect([...heard]).toContain("book"))
    await eventually(() => expect([...heard]).toContain("complete"))
    // A feed that is handed in hears the news of the markets on the same line.
    const { ticker, openTs, closeTs } = windowSpec(NOON + 15 * MINUTE)
    await eventually(() => {
      exchange.announce({
        ...{ event_type: "created", market_ticker: ticker },
        ...{ open_ts: openTs / 1_000, close_ts: closeTs / 1_000 },
        price_level_structure: "linear_cent",
      })
      expect([...heard]).toContain("facts")
    })
  })

  it("lets several hubs spend from one allowance of requests", async () => {
    const { now } = testClock(NOON + 5 * MINUTE)
    const exchange = await MockExchange.start({ now })
    cleanups.push(() => exchange.stop())
    const ether = upDownOf("KXETH15M")
    if (!ether) throw new Error("Ether's series is not listed")
    for (const spec of [windowSpec(NOON), windowSpec(NOON, {}, ether)])
      exchange.floor.addMarket(spec)
    const budget = hubBudget(now)
    const spent: number[] = []
    const shared = {
      ...budget,
      take: (...call: Parameters<typeof budget.take>) => {
        spent.push(call[0])
        return budget.take(...call)
      },
    }
    for (const of of [undefined, ether]) {
      const hub = openHub({
        ...parseKey(null),
        hosts: exchange.hosts,
        clock: { ...systemClock, now },
        budget: shared,
        ...(of && { of }),
      })
      cleanups.push(() => hub.stop())
      hub.start()
    }
    // Both hubs read their events through the one allowance that was handed in.
    await eventually(() => expect(spent.length).toBeGreaterThanOrEqual(4))
  })

  it("never signs with a key that Kalshi turns down", async () => {
    const { exchange, signed, kalshi, findStrike } = await setup(
      ({ credentials }) => ({
        credentials: { ...credentials, keyId: "somebody-else" },
      })
    )
    await eventually(() => expect(kalshi()?.state).toBe("delayed"))
    expect(kalshi()?.note).toContain("Kalshi refused the API key")
    await findStrike()
    expect(signed).not.toContain(true)
    expect(exchange.connections).toBe(0)
  })
})
