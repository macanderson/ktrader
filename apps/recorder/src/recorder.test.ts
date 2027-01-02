import {
  appendFileSync,
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import type { AddressInfo } from "node:net"
import { join } from "node:path"

import type { Exchange } from "@ktrader/feeds/exchanges/exchange"
import { fakeSockets } from "@ktrader/feeds/exchanges/fake-socket"
import type { FakeSocket } from "@ktrader/feeds/exchanges/fake-socket"
import type { Candle } from "@ktrader/kalshi/normalize"
import { afterEach, describe, expect, it, vi } from "vitest"

import { parseManifest } from "./archive"
import type { Manifest } from "./archive"
import { ContractRecorder } from "./contracts"
import {
  DAY,
  fileName,
  HOUR,
  hourOf,
  manifestName,
  MINUTE,
  nightlyName,
  SERVER_HEALTH,
} from "./format"
import type { Line } from "./format"
import type { Health, PublishedHealth } from "./health"
import { LockError, STALE_AFTER } from "./lock"
import { unsafeIn } from "./notify"
import { readHour } from "./reader"
import { Recorder } from "./recorder"
import type { RecorderOptions } from "./recorder"
import { bookAt } from "./replay"
import { ForbiddenSourceError } from "./sources"
import {
  FAST,
  liveClock,
  marketOf,
  NOON,
  startExchange,
} from "./testing/exchange"
import type { TestExchange } from "./testing/exchange"
import { testClockSource, TRACKING } from "./testing/clock"
import {
  all,
  cleanFolders,
  only,
  packedLines,
  tempFolder,
  until,
  walLines,
} from "./testing/files"
import { testStore } from "./testing/stores"
import type { TestStore } from "./testing/stores"

const MB = 1024 * 1024
/** A test jumps the clock by hours. That must not look like a dead connection. */
const PATIENT = { ...FAST, silenceMs: 40 * DAY }
const START = NOON + MINUTE
const FAMILY = "KXBTC15M"
const STREAMS = [FAMILY, "INDEX", "SPOT"]
const KRAKEN = "wss://ws.kraken.com/v2"
const BITSTAMP = "wss://ws.bitstamp.net"

interface Running extends TestExchange {
  recorder: Recorder
  dataDir: string
  primary: TestStore
  second: TestStore
  logs: string[]
  sockets: FakeSocket[]
  /** The market that trades during the whole test. */
  ticker: string
  /** Free bytes the disk reports. */
  disk: { free: number }
  /** What the webhook was sent. */
  posted: unknown[]
  /** The lines of a stream's write-ahead file for the hour of `ts`. */
  wal(stream: string, ts?: number): Line[]
  /** Prices from Kraken for Bitcoin. */
  kraken(bid: number, ask: number): void
  /** And from Bitstamp. */
  bitstamp(bid: number, ask: number): void
  /** Starts another recorder on the same exchange, in the same folder unless one is given. */
  again(change?: Partial<RecorderOptions["config"]>): Promise<Recorder>
  manifest(store?: TestStore, day?: string): Promise<Manifest | null>
}

const stops: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop()
  cleanFolders()
})

async function run(
  change: Partial<RecorderOptions["config"]> = {},
  more: Partial<RecorderOptions> = {}
): Promise<Running> {
  const test = await startExchange(START)
  const { exchange, clock } = test
  const spec = marketOf(FAMILY, NOON, { closeTs: NOON + 30 * DAY })
  exchange.floor.addMarket(spec)
  exchange.floor.setBook(spec.ticker, {
    bid: [[4_000, 1_000]],
    ask: [[6_000, 500]],
  })
  const dataDir = join(tempFolder(), "data")
  const primary = testStore("primary store")
  const second = testStore("second copy")
  const logs: string[] = []
  const sockets = fakeSockets()
  const disk = { free: 50_000 * MB }
  const posted: unknown[] = []
  const live = liveClock(clock)
  const { floor } = exchange

  /** The mock has no minute prices, so they are made from the trades it printed. */
  const candles: RecorderOptions["rest"]["candles"] = (
    tickers,
    { fromTs, toTs }
  ) =>
    Promise.resolve(
      new Map(
        tickers.map((ticker) => [
          ticker,
          floor.prints
            .filter((print) => print.ticker === ticker)
            .map(({ ts, qty }) => ({
              endTs: Math.floor(ts / MINUTE) * MINUTE + MINUTE,
              qty,
            }))
            .filter(({ endTs }) => endTs > fromTs && endTs <= toTs)
            .map(({ endTs, qty }): Candle => ({
              endTs,
              bid: null,
              ask: null,
              price: null,
              qty,
            })),
        ])
      )
    )

  const options = (
    over: Partial<RecorderOptions["config"]> = {}
  ): RecorderOptions => ({
    config: {
      credentials: exchange.credentials,
      dataDir,
      primary,
      second,
      families: [FAMILY],
      extraFamilies: [],
      coins: ["BTC"],
      indexIds: { BTC: "BRTI" },
      flushMs: 20,
      minFreeBytes: 1_024 * MB,
      lowFreeBytes: 20_480 * MB,
      verifyMs: 0,
      listMs: 5 * MINUTE,
      nightlyUtcHour: 6,
      notifyUrl: null,
      notifyTopic: null,
      healthPort: 0,
      copyFrom: null,
      healthStore: null,
      restPerSecond: 30,
      secrets: ["key-id-0001"],
      ...change,
      ...over,
    },
    socketUrl: exchange.hosts.socket,
    rest: {
      list: (...call) => test.rest.list(...call),
      trades: (...call) => test.rest.trades(...call),
      candles,
    },
    clock: live,
    log: (level, message) => logs.push(`${level}: ${message}`),
    freeBytes: () => Promise.resolve(disk.free),
    random: () => 0.5,
    fetch: (_, init) => {
      posted.push(
        JSON.parse(typeof init?.body === "string" ? init.body : "null")
      )
      return Promise.resolve(new Response("ok"))
    },
    sleep: () => Promise.resolve(),
    WebSocket: sockets.WebSocket,
    timing: PATIENT,
    ...more,
  })

  const started: Recorder[] = []
  const start = async (
    over?: Partial<RecorderOptions["config"]>
  ): Promise<Recorder> => {
    const recorder = await Recorder.start(options(over))
    started.push(recorder)
    return recorder
  }
  stops.push(async () => {
    for (const recorder of started) await recorder.stop("the test is over")
    live.stop()
    await exchange.stop()
  })
  const recorder = await start()
  const running: Running = {
    ...test,
    recorder,
    dataDir,
    primary,
    second,
    logs,
    sockets: sockets.made,
    ticker: spec.ticker,
    disk,
    posted,
    wal: (stream, ts = clock.now()) =>
      walLines(join(dataDir, "wal", `${hourOf(ts)}.${stream}.ndjson`)),
    kraken: (bid, ask) => {
      const socket = sockets.made.findLast(
        ({ url, closed }) => url === KRAKEN && !closed
      )
      socket?.say({
        channel: "ticker",
        type: "update",
        data: [
          {
            symbol: "BTC/USD",
            bid,
            ask,
            last: ask,
            timestamp: new Date(clock.now() - 15).toISOString(),
          },
        ],
      })
    },
    bitstamp: (bid, ask) => {
      const socket = sockets.made.findLast(
        ({ url, closed }) => url === BITSTAMP && !closed
      )
      socket?.say({
        event: "data",
        channel: "order_book_btcusd",
        data: {
          microtimestamp: `${(clock.now() - 30) * 1_000}`,
          bids: [[bid.toFixed(2), "1"]],
          asks: [[ask.toFixed(2), "1"]],
        },
      })
    },
    again: start,
    manifest: async (store = primary, day = "2027-01-05") => {
      const body = await store.read(manifestName(day))
      return body && parseManifest(body)
    },
  }
  for (const socket of sockets.made) socket.emit("open")
  return running
}

/** Waits until the books are whole and the index and the prices flow. */
async function flowing(test: Running): Promise<void> {
  await until(async () => {
    test.exchange.index(64_000, test.clock.now())
    test.kraken(64_000.1, 64_000.2)
    await test.recorder.settled()
    return (
      only(test.wal(FAMILY), "snapshot").length > 0 &&
      only(test.wal(FAMILY), "resume").length > 0 &&
      only(test.wal("INDEX"), "index").length > 0 &&
      only(test.wal("SPOT"), "spot").length > 0
    )
  }, "everything to flow")
}

/** Whether a stream has a file for the hour that the clock shows. */
const hasHour = ({ dataDir, clock }: Running, stream: string): boolean =>
  existsSync(join(dataDir, "wal", `${hourOf(clock.now())}.${stream}.ndjson`))

const logged = (test: Running, text: string): boolean =>
  test.logs.some((line) => line.includes(text))

describe("the recorder as a whole", () => {
  it("writes order books, trades, the index and exchange prices to the disk within the flush time", async () => {
    const test = await run()
    await flowing(test)
    const { floor } = test.exchange
    floor.setBook(test.ticker, { bid: [[4_100, 300]], ask: [[6_000, 500]] })
    floor.trade(test.ticker, "yes", 6_000, 200)
    // Nobody asks for a flush: the timer does it.
    await until(
      () => only(test.wal(FAMILY), "trade").length === 1,
      "the trade to reach the disk"
    )

    const contracts = test.wal(FAMILY)
    expect(contracts[0]).toMatchObject({
      t: "header",
      format: 1,
      stream: FAMILY,
      hour: "2027-01-05T17",
      bookPrices: "yes",
    })
    expect(contracts.map(({ t }) => t).slice(1, 5)).toEqual([
      "gap",
      "follow",
      "snapshot",
      "resume",
    ])
    expect(only(contracts, "delta").length).toBeGreaterThanOrEqual(3)
    for (const line of [
      ...only(contracts, "delta"),
      ...only(contracts, "trade"),
    ]) {
      expect(line.ts).toBeGreaterThan(START - MINUTE)
      expect(line.seenTs).toBeGreaterThanOrEqual(line.ts ?? Infinity)
    }
    expect(only(test.wal("INDEX"), "index")[0]).toMatchObject({ coin: "BTC" })
    expect(only(test.wal("SPOT"), "spot")[0]).toMatchObject({
      venue: "kraken",
      coin: "BTC",
      bid: 64_000.1,
    })
    expect(
      logged(
        test,
        `Recording ${FAMILY}, the official index and prices from Kraken and Bitstamp. Copies go to the primary store and the second copy.`
      )
    ).toBe(true)
  })

  it("compresses each finished hour, copies it twice, keeps a manifest and only then deletes the local file", async () => {
    const test = await run()
    await flowing(test)
    test.exchange.floor.setBook(test.ticker, { bid: [[4_200, 700]] })
    await until(
      () => only(test.wal(FAMILY), "delta").length >= 2,
      "the change to reach the disk"
    )
    const before = test.clock.now()
    // The second copy is down when the hour turns.
    test.second.down = true
    test.clock.jump(HOUR)

    const names = STREAMS.map((stream) => fileName(stream, "2027-01-05T17"))
    await until(
      async () =>
        (await test.manifest())?.files.filter(({ copies }) => copies.primary)
          .length === 3,
      "the hour to reach the primary store"
    )
    expect((await test.primary.list("recordings/")).sort()).toEqual(
      [...names, manifestName("2027-01-05")].sort()
    )
    // Not yet copied twice, so the local files stay.
    const spool = join(test.dataDir, "spool", "recordings", "2027-01-05")
    expect(readdirSync(spool).sort()).toEqual(
      [...names.map((name) => name.split("/").at(-1)), "manifest.json"].sort()
    )
    expect(logged(test, "warn: Copying to the second copy failed")).toBe(true)
    expect(test.recorder.health().copies.waiting).toEqual({
      primary: 0,
      second: 3,
    })

    test.second.down = false
    test.clock.jump(10 * MINUTE)
    await until(
      async () =>
        (await test.manifest(test.second))?.files.every(
          ({ copies }) => copies.primary && copies.second
        ) ?? false,
      "the second copy"
    )
    await until(
      () => readdirSync(spool).join() === "manifest.json",
      "the local files to be deleted"
    )
    expect(readdirSync(join(test.dataDir, "wal")).sort()).toEqual(
      STREAMS.map((stream) => `2027-01-05T18.${stream}.ndjson`).sort()
    )

    for (const name of names)
      expect(await test.second.read(name)).toEqual(
        await test.primary.read(name)
      )
    const body = await test.primary.read(names[0] ?? "")
    const lines = packedLines(body ?? new Uint8Array())
    expect(lines[0]?.t).toBe("header")
    expect(lines.at(-1)).toMatchObject({ t: "end", lines: lines.length - 1 })
    const manifest = await test.manifest()
    expect(manifest?.seal.days).toBe(28)
    const entry = manifest?.files.find(({ stream }) => stream === FAMILY)
    expect(entry).toMatchObject({
      kind: "hour",
      hour: "2027-01-05T17",
      sealedUntil: "2027-02-02T18:00:00.000Z",
      bytes: body?.byteLength,
      stats: { lines: lines.length, ended: true, markets: [test.ticker] },
    })

    // The new hour starts with the book as it stood, so it can be read without the old one.
    const next = test.wal(FAMILY)
    expect(next.slice(0, 2).map(({ t }) => t)).toEqual(["header", "snapshot"])
    expect(next[1]).toMatchObject({
      src: "checkpoint",
      msg: { market_ticker: test.ticker, yes_dollars_fp: [["0.4200", "7.00"]] },
    })

    // And the stored hour gives back the book of any moment, through the sealed reader.
    const hour = await readHour(test.primary, FAMILY, "2027-01-05T17", {
      now: test.clock.now(),
      unseal: { reason: "A test reads back what it has just recorded." },
    })
    const book = await bookAt(await all(hour.lines()), test.ticker, before)
    expect(book?.bids).toEqual([{ price: 4_200, qty: 700 }])
  })

  it("throws away the hours before the one it takes over from, and keeps every hour after", async () => {
    const test = await run({ copyFrom: "2027-01-05T18" })
    await flowing(test)
    test.clock.jump(HOUR)
    await until(
      () => logged(test, "The hour 2027-01-05T17 of KXBTC15M is not kept."),
      "the first hour to be thrown away"
    )
    test.clock.jump(HOUR)
    const kept = STREAMS.map((stream) => fileName(stream, "2027-01-05T18"))
    await until(
      async () =>
        (await test.manifest())?.files.filter(({ copies }) => copies.primary)
          .length === 3,
      "the second hour to reach the primary store"
    )
    expect(await test.primary.list("recordings/")).toEqual(
      [...kept, manifestName("2027-01-05")].sort()
    )
    // Nothing of the first hour is left on this machine either.
    await until(
      () =>
        readdirSync(join(test.dataDir, "wal")).every(
          (name) => !name.includes("2027-01-05T17")
        ),
      "the first hour's files to be gone"
    )
  })

  it("leaves its health report in the store for it, and a last one when it stops", async () => {
    const store = testStore("health store")
    const test = await run({ healthStore: store })
    await flowing(test)
    const report = async (): Promise<PublishedHealth | null> => {
      const body = await store.read(SERVER_HEALTH)
      return (
        body && (JSON.parse(new TextDecoder().decode(body)) as PublishedHealth)
      )
    }
    test.clock.jump(MINUTE)
    await until(async () => (await report()) !== null, "the first report")
    // Nothing was recorded before this test began, and nothing else was either.
    expect(await report()).toMatchObject({
      recording: true,
      secondCopy: true,
      hours: STREAMS.map((stream) => ({ stream, stored: 0 })),
    })
    expect(await test.primary.read(SERVER_HEALTH)).toBeNull()
    // A store that is down does not disturb the recording.
    store.down = true
    test.clock.jump(MINUTE)
    await test.recorder.settled()
    expect(test.recorder.health().recording).toBe(true)
    store.down = false
    await test.recorder.stop("it was told to with SIGTERM")
    expect(await report()).toMatchObject({ recording: false })
  })

  it("lets no second recorder write the same files", async () => {
    const test = await run()
    await expect(test.again()).rejects.toThrow(LockError)
    await expect(test.again()).rejects.toThrow(
      `Another recorder is already writing to ${test.dataDir}`
    )
    // The first one is not disturbed.
    await flowing(test)
    expect(test.recorder.health().recording).toBe(true)
  })

  it("stops by itself when another recorder took the folder over", async () => {
    const test = await run()
    await flowing(test)
    writeFileSync(
      join(test.dataDir, "lock", "owner.json"),
      JSON.stringify({ token: "someone else", pid: 1, host: "elsewhere" })
    )
    test.clock.jump(6_000)
    expect(await test.recorder.stopped).toBe("another recorder took over")
    expect(
      logged(
        test,
        "Another recorder has taken over this folder. This one stops, so that the two never write the same files."
      )
    ).toBe(true)
    // The lock is the other one's now and stays.
    expect(existsSync(join(test.dataDir, "lock", "owner.json"))).toBe(true)
  })

  it("stops to be started again when the clock was far ahead and is right again", async () => {
    const test = await run()
    test.clock.jump(2 * DAY)
    await until(
      () => test.recorder.health().ts > START + DAY && hasHour(test, "INDEX"),
      "the recorder to follow the clock"
    )
    test.clock.jump(-2 * DAY)
    expect(await test.recorder.stopped).toBe("the clock was set back")
    // Whoever starts next goes on with the right time and is not held up by the lock.
    const next = await test.again()
    const health = next.health()
    expect(health.recording).toBe(true)
    expect(health.ts).toBeLessThan(START + DAY)
  })

  it("goes on when the clock is only set right by some seconds", async () => {
    const test = await run()
    await flowing(test)
    test.clock.jump(-5_000)
    await flowing(test)
    test.clock.jump(11_000)
    await flowing(test)
    expect(test.recorder.health().recording).toBe(true)
  })
})

describe("health", () => {
  const freePort = (): Promise<number> =>
    new Promise((resolve) => {
      const server = createServer()
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as AddressInfo
        server.close(() => {
          resolve(port)
        })
      })
    })

  it("is in a file and at an endpoint on this machine, and turns bad when Kalshi is gone", async () => {
    const test = await run({ healthPort: await freePort() })
    await flowing(test)
    test.clock.jump(6_000)
    const port = test.recorder.healthPort ?? 0
    const ask = async (): Promise<{ status: number; health: Health }> => {
      const answer = await fetch(`http://127.0.0.1:${port}/health`)
      return { status: answer.status, health: (await answer.json()) as Health }
    }
    await until(async () => {
      // The index comes every second. Without it health would rightly complain.
      test.exchange.index(64_000, test.clock.now())
      return (await ask()).status === 200
    }, "health to be good")
    const good = await ask()
    expect(good.health).toMatchObject({
      ok: true,
      recording: true,
      problems: [],
      kalshi: { connected: true, markets: 1 },
      disk: { freeMb: 50_000 },
      copies: { waiting: { primary: 0, second: 0 }, unpacked: 0 },
      nightly: null,
    })
    expect(good.health.index.BTC).toBeGreaterThan(START)
    expect(good.health.spot["kraken:BTC"]).toBeGreaterThan(START)
    expect(
      logged(
        test,
        `Health is at http://127.0.0.1:${port}/health and in ${test.recorder.healthPath}.`
      )
    ).toBe(true)

    test.exchange.refuse = 503
    test.exchange.disconnect()
    await until(async () => (await ask()).status === 503, "health to turn bad")
    const bad = await ask()
    expect(bad.health.ok).toBe(false)
    expect(bad.health.kalshi.connected).toBe(false)
    expect(bad.health.problems.length).toBeGreaterThan(0)

    test.clock.jump(6_000)
    await until(
      () =>
        (JSON.parse(readFileSync(test.recorder.healthPath, "utf8")) as Health)
          .ok === false,
      "the health file to turn bad"
    )
    // No price, no ticker and no key in what health says.
    const text = readFileSync(test.recorder.healthPath, "utf8")
    expect(text).not.toContain(test.ticker)
    expect(text).not.toContain("64000")
    expect(text).not.toContain(test.exchange.credentials.keyId)

    // A problem that lasts is said in the log once, and so is the end of it.
    const said = (problem: string): number =>
      test.logs.filter((line) => line === `warn: ${problem}`).length
    let lasting = ""
    await until(async () => {
      test.clock.jump(6_000)
      await new Promise((resolve) => setTimeout(resolve, 100))
      const { health } = await ask()
      lasting = health.problems.find((problem) => said(problem) > 0) ?? ""
      return lasting !== ""
    }, "the problem in the log")
    for (let look = 0; look < 3; look++) {
      test.clock.jump(6_000)
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    expect((await ask()).health.problems).toContain(lasting)
    expect(said(lasting)).toBe(1)
    test.exchange.refuse = null
    await until(async () => {
      test.clock.jump(2_000)
      test.exchange.index(64_000, test.clock.now())
      test.kraken(64_000.3, 64_000.4)
      test.bitstamp(64_000.2, 64_000.5)
      await new Promise((resolve) => setTimeout(resolve, 100))
      return logged(test, "info: Everything is being recorded again.")
    }, "the all-clear in the log")
  })

  it("warns when the disk gets full, which is no problem yet, so that an update is not taken back for it", async () => {
    const test = await run()
    await flowing(test)
    expect(test.recorder.health().warnings).toEqual([])
    test.disk.free = 10_000 * MB
    await until(() => {
      test.clock.jump(6_000)
      return logged(test, "warn: The disk is getting full: less than 10 GB ")
    }, "the warning")
    const { recording, problems, warnings } = test.recorder.health()
    expect(recording).toBe(true)
    expect(warnings).toEqual([expect.stringContaining("stops at 1 GB")])
    // `comes_up` in deploy/aws/ktrader-recorder.sh takes an update back for a problem.
    expect(problems.join(" ")).not.toContain("disk")
  })

  it("says which exchange sends no prices", async () => {
    const test = await run()
    await flowing(test)
    test.clock.jump(61_000)
    test.exchange.index(64_000, test.clock.now())
    expect(test.recorder.health().problems).toContain(
      "No prices are arriving from kraken BTC, bitstamp BTC."
    )
  })
})

describe("the recorder's clock on the tape", () => {
  /** A recorder whose clock can be asked. */
  async function runWithClock(says: Partial<typeof TRACKING> | null = {}) {
    const at = { now: (): number => START }
    const source = testClockSource(() => at.now())
    source.says = says && { ...TRACKING, ...says }
    const test = await run({}, { clockSource: source.clockSource })
    at.now = () => test.clock.now()
    return { ...test, source }
  }

  it("is the first line of every file after its header, and comes again each minute and in the next hour", async () => {
    const test = await runWithClock()
    await flowing(test)
    for (const stream of STREAMS)
      expect(test.wal(stream)[1]).toEqual({
        t: "clock",
        ts: null,
        seenTs: expect.any(Number) as number,
        wallUs: expect.any(Number) as number,
        monoUs: expect.any(Number) as number,
        ...TRACKING,
        // Nobody knows what happened to the clock before.
        stepUs: null,
      })
    const before = test.clock.now()
    test.clock.jump(61_000)
    await until(async () => {
      await test.recorder.settled()
      return STREAMS.every(
        (stream) => only(test.wal(stream), "clock").length === 2
      )
    }, "the clock lines of the next minute")
    expect(
      only(test.wal("SPOT"), "clock").at(-1)?.seenTs
    ).toBeGreaterThanOrEqual(before + 61_000)

    test.clock.jump(HOUR)
    await until(() => hasHour(test, "SPOT"), "the next hour")
    await test.recorder.settled()
    for (const stream of STREAMS)
      expect(test.wal(stream)[1]).toMatchObject({
        t: "clock",
        offsetUs: -1.311,
      })
    expect(test.recorder.health()).toMatchObject({
      clock: { offsetUs: -1.311, errorUs: 91.788, unknown: null },
    })
  })

  it("comes again after a restart, which nobody watched the clock through", async () => {
    const test = await runWithClock()
    await flowing(test)
    await test.recorder.stop("a restart")
    await test.again()
    await test.recorder.settled()
    await until(
      () => only(test.wal("INDEX"), "clock").length === 2,
      "the line of the second run"
    )
    expect(
      only(test.wal("INDEX"), "clock").map(({ stepUs }) => stepUs)
    ).toEqual([null, null])
  })

  it("writes unknown when nobody can say, tells a step at once, and warns of it", async () => {
    const test = await runWithClock()
    await flowing(test)
    test.source.says = null
    test.source.stepUs = -250_000
    await until(async () => {
      await test.recorder.settled()
      return only(test.wal("INDEX"), "clock").length === 2
    }, "the line about the step")
    expect(only(test.wal("INDEX"), "clock").at(-1)).toMatchObject({
      offsetUs: null,
      errorUs: null,
      synchronised: null,
      stepUs: -250_000,
      why: "chronyd did not answer within 1000 ms",
    })
    test.clock.jump(4 * MINUTE)
    await until(
      () =>
        test.recorder
          .health()
          .warnings.some((warning) =>
            warning.includes("server's clock is off")
          ),
      "the warning"
    )
    expect(test.recorder.health().problems.join(" ")).not.toContain("clock")
  })

  // `comes_up` in deploy/aws/ktrader-recorder.sh asks for `recording` and `ok`.
  it.each([
    [
      "follows no time source",
      { offsetUs: null, errorUs: null, synchronised: false, source: null },
    ],
    ["may be off by more than 10 ms", { offsetUs: 20_000 }],
  ])(
    "stays ok when the clock %s, so that an update is not taken back for it",
    async (says, tracking) => {
      const test = await runWithClock(tracking)
      await flowing(test)
      expect(test.recorder.health()).toMatchObject({
        ok: true,
        recording: true,
        problems: [],
        warnings: [expect.stringContaining(says)],
      })
    }
  )

  it("says when each message arrived to the microsecond, and only messages", async () => {
    const test = await runWithClock()
    await flowing(test)
    test.exchange.floor.trade(test.ticker, "yes", 6_000, 200)
    await until(async () => {
      await test.recorder.settled()
      return only(test.wal(FAMILY), "trade").length > 0
    }, "the trade")
    const lines = STREAMS.flatMap((stream) => test.wal(stream))
    for (const line of lines)
      expect([line.t, line.seenUs]).toEqual([
        line.t,
        ["snapshot", "delta", "trade", "index", "spot", "market"].includes(
          line.t
        )
          ? 321
          : undefined,
      ])
    // A copy of our own book did not arrive from anywhere.
    test.clock.jump(HOUR)
    await until(() => hasHour(test, FAMILY), "the next hour")
    await test.recorder.settled()
    const copies = only(test.wal(FAMILY), "snapshot").filter(
      ({ src }) => src !== "kalshi"
    )
    expect(copies.length).toBeGreaterThan(0)
    for (const copy of copies) expect(copy.seenUs).toBeUndefined()
  })

  it("says nothing of a clock that nobody can ask about, as in every file from before", async () => {
    const test = await run()
    await flowing(test)
    for (const stream of STREAMS) {
      expect(only(test.wal(stream), "clock")).toEqual([])
      for (const line of test.wal(stream))
        expect(line).not.toHaveProperty("seenUs")
    }
    expect(test.recorder.health()).not.toHaveProperty("clock")
  })
})

describe("when the disk is nearly full", () => {
  it("stops recording, says so plainly, and starts again with a gap and fresh books when there is room", async () => {
    const test = await run()
    await flowing(test)
    const { floor } = test.exchange
    test.disk.free = 500 * MB
    // The disk is looked at every five seconds. The index keeps coming meanwhile.
    test.clock.jump(3_000)
    test.exchange.index(64_050, test.clock.now())
    await new Promise((resolve) => setTimeout(resolve, 100))
    test.clock.jump(3_000)
    await until(() => !test.recorder.health().recording, "recording to stop")
    expect(
      logged(
        test,
        "error: The disk is nearly full. Recording has stopped, so that no file is damaged. Free some space. Recording starts again by itself."
      )
    ).toBe(true)
    expect(test.recorder.health().problems).toContain(
      "Recording has stopped, because the disk is nearly full: 500 MB are free and 1024 MB are needed. Free some space. Recording starts again by itself."
    )
    await test.recorder.settled()
    const stoppedAt = test.wal(FAMILY).length
    for (const stream of STREAMS)
      expect(only(test.wal(stream), "gap").map(({ cause }) => cause)).toContain(
        "disk full"
      )

    // Nothing is written meanwhile.
    floor.setBook(test.ticker, { bid: [[4_300, 900]] })
    floor.trade(test.ticker, "no", 4_300, 100)
    test.exchange.index(64_100, test.clock.now())
    test.kraken(64_100.1, 64_100.2)
    await new Promise((resolve) => setTimeout(resolve, 150))
    await test.recorder.settled()
    expect(test.wal(FAMILY)).toHaveLength(stoppedAt)

    // A little room is not enough. It has to be a quarter above the line.
    test.disk.free = 1_100 * MB
    test.clock.jump(6_000)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(test.recorder.health().recording).toBe(false)

    test.disk.free = 5_000 * MB
    test.clock.jump(6_000)
    await until(() => test.recorder.health().recording, "recording to start")
    expect(
      logged(test, "info: Recording again. The time in between is a gap.")
    ).toBe(true)
    await until(async () => {
      await test.recorder.settled()
      return test.wal(FAMILY).at(-1)?.t === "resume"
    }, "the gap to end")
    const after = test.wal(FAMILY).slice(stoppedAt)
    // The book is read again from Kalshi before the gap ends.
    expect(only(after, "snapshot").at(-1)).toMatchObject({
      src: "kalshi",
      msg: { yes_dollars_fp: [["0.4300", "8.00"]] },
    })
    expect(only(after, "trade")).toEqual([])
    // Every line of the file is whole.
    const text = readFileSync(
      join(test.dataDir, "wal", `2027-01-05T17.${FAMILY}.ndjson`),
      "utf8"
    )
    expect(text.endsWith("\n")).toBe(true)
  })

  it("stops recording when the disk cannot keep up with writing, until the backlog is written", async () => {
    // Nothing flushes by itself in this test: what is written waits until the test says so.
    const test = await run({ flushMs: 600_000 }, { backlogLimitBytes: 20_000 })
    await flowing(test)
    expect(test.recorder.health().recording).toBe(true)
    for (let i = 0; i < 300; i++)
      test.exchange.index(64_000 + i, test.clock.now())
    await new Promise((resolve) => setTimeout(resolve, 200))
    test.clock.jump(1_100)
    await until(() => !test.recorder.health().recording, "recording to stop")
    expect(
      logged(
        test,
        "error: The disk cannot keep up with writing. Recording has stopped until the backlog is written."
      )
    ).toBe(true)
    expect(test.recorder.health().problems).toContain(
      "Recording has stopped, because the disk cannot keep up with writing. It starts again by itself once the backlog is written."
    )
    // The backlog stays, and so does the stop.
    test.clock.jump(1_100)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(test.recorder.health().recording).toBe(false)
    await until(async () => {
      await test.recorder.settled()
      test.clock.jump(1_100)
      await new Promise((resolve) => setTimeout(resolve, 300))
      return logged(test, "info: Recording again.")
    }, "recording to start")
    await test.recorder.settled()
    for (const stream of STREAMS)
      expect(only(test.wal(stream), "gap").map(({ cause }) => cause)).toContain(
        "slow consumer"
      )
  })
})

describe("stopping and starting", () => {
  it("writes what it settles about the books as it stops before the last line", async () => {
    const test = await run()
    await flowing(test)
    const settle = vi
      .spyOn(ContractRecorder.prototype, "stop")
      .mockImplementation(function (this: ContractRecorder) {
        // Any line will do.
        this.unlist("lost connection", null)
      })
    try {
      await test.recorder.stop("a test")
      expect(
        test
          .wal(FAMILY)
          .slice(-2)
          .map(({ t }) => t)
      ).toEqual(["gap", "stop"])
    } finally {
      settle.mockRestore()
    }
  })

  it("stops cleanly: a last line in every file, everything on disk, the lock given back", async () => {
    const test = await run()
    await flowing(test)
    test.exchange.floor.setBook(test.ticker, { bid: [[4_400, 100]] })
    await until(() => only(test.wal(FAMILY), "delta").length >= 2, "the change")
    await test.recorder.stop("it was told to with SIGTERM")
    // A second call is harmless.
    await test.recorder.stop("again")

    expect(await test.recorder.stopped).toBe("it was told to with SIGTERM")
    for (const stream of STREAMS)
      expect(test.wal(stream).at(-1)).toMatchObject({
        t: "stop",
        reason: "it was told to with SIGTERM",
      })
    expect(existsSync(join(test.dataDir, "lock"))).toBe(false)
    expect(test.logs.slice(-2)).toEqual([
      "info: Stopping, because it was told to with SIGTERM.",
      "info: Stopped.",
    ])
    const health = JSON.parse(
      readFileSync(test.recorder.healthPath, "utf8")
    ) as Health
    expect(health).toMatchObject({
      ok: false,
      recording: false,
      problems: expect.arrayContaining([
        "The recorder is stopping.",
      ]) as string[],
    })
    expect(test.sockets.every(({ closed }) => closed)).toBe(true)
  })

  it("goes on in the same files after a restart, and marks the time it was away", async () => {
    const test = await run()
    await flowing(test)
    await test.recorder.stop("it was told to with SIGTERM")
    const before = test.wal(FAMILY)
    const lastSeenTs = before.at(-1)?.seenTs ?? 0
    test.clock.jump(90_000)
    test.exchange.floor.setBook(test.ticker, { bid: [[4_500, 200]] })

    const second = await test.again()
    for (const socket of test.sockets) if (!socket.closed) socket.emit("open")
    await until(async () => {
      await second.settled()
      return only(test.wal(FAMILY).slice(before.length), "resume").length > 0
    }, "the books to be whole again")
    const after = test.wal(FAMILY)
    // The same file, continued: one header, and the old lines untouched.
    expect(after.slice(0, before.length)).toEqual(before)
    expect(only(after, "header")).toHaveLength(1)
    const added = after.slice(before.length)
    expect(added[0]).toMatchObject({
      t: "gap",
      cause: "restart",
      fromTs: lastSeenTs,
    })
    expect(added[0]?.seenTs).toBeGreaterThanOrEqual(lastSeenTs + 90_000)
    expect(only(added, "snapshot")[0]).toMatchObject({
      src: "kalshi",
      msg: { yes_dollars_fp: [["0.4500", "2.00"]] },
    })
    expect(
      logged(
        test,
        "info: Found the files of an earlier run. The time since then is marked as a gap."
      )
    ).toBe(true)
    for (const stream of ["INDEX", "SPOT"])
      expect(
        only(test.wal(stream), "gap").filter(
          ({ cause, fromTs }) => cause === "restart" && fromTs !== null
        ).length
      ).toBeGreaterThan(0)
  })

  it("says so after a crash: the half-written line is cut off and the time since is a gap", async () => {
    const test = await run()
    await flowing(test)
    await test.recorder.settled()
    // What the disk looks like when the power goes: the files as they are, the lock still there,
    // and half a line at the end.
    const crashed = join(tempFolder(), "data")
    cpSync(test.dataDir, crashed, { recursive: true, preserveTimestamps: true })
    const file = join(crashed, "wal", `2027-01-05T17.${FAMILY}.ndjson`)
    const whole = walLines(file)
    appendFileSync(file, '{"t":"delta","ts":17991684')
    test.clock.jump(STALE_AFTER + 1_000)

    const second = await test.again({ dataDir: crashed })
    await second.settled()
    const after = walLines(file)
    expect(after.slice(0, whole.length)).toEqual(whole)
    expect(after[whole.length]).toMatchObject({
      t: "gap",
      cause: "restart",
      fromTs: whole.at(-1)?.seenTs,
    })
    expect(
      logged(
        test,
        "info: Found the files of an earlier run. The time since then is marked as a gap, and 26 bytes of a half-written line were cut off."
      )
    ).toBe(true)
  })

  it("closes an hour that ended while the recorder was down, and copies it", async () => {
    const test = await run()
    await flowing(test)
    await test.recorder.stop("it was told to with SIGTERM")
    test.clock.jump(2 * HOUR)
    await test.again()
    await until(
      async () =>
        (await test.manifest())?.files.filter(
          ({ copies }) => copies.primary && copies.second
        ).length === 3,
      "the old hour to be copied"
    )
    const body = await test.primary.read(fileName(FAMILY, "2027-01-05T17"))
    const lines = packedLines(body ?? new Uint8Array())
    expect(lines.slice(-3).map(({ t }) => t)).toEqual(["stop", "gap", "end"])
    expect(lines.at(-2)).toMatchObject({ cause: "restart" })
  })
})

describe("the nightly check", () => {
  it("runs after the nightly hour, saves what it fetched in both stores and sends one line", async () => {
    const test = await run({
      notifyUrl: "https://hooks.example.com/services/T000/sEcReT",
      secrets: [
        "key-id-0001",
        "https://hooks.example.com/services/T000/sEcReT",
      ],
    })
    await flowing(test)
    test.exchange.floor.trade(test.ticker, "yes", 6_000, 200)
    await until(() => only(test.wal(FAMILY), "trade").length === 1, "the trade")
    // To the next morning, a little after six (UTC). The check waits until the last hour is packed.
    test.clock.jump(13 * HOUR)
    await until(
      async () => ((await test.manifest())?.files.length ?? 0) >= 3,
      "the hour to be stored"
    )
    test.clock.jump(5 * MINUTE)
    await until(() => test.posted.length > 0, "the line to be sent", 30_000)

    const line = readFileSync(
      join(test.dataDir, "status", "nightly.txt"),
      "utf8"
    ).trimEnd()
    expect(line).toMatch(
      /^ktrader recorder 2027-01-05: missing\. KXBTC15M: hours 00, 01 and 21 more not recorded; \d+ gaps?, /
    )
    expect(test.posted).toEqual([{ text: line }])
    expect(unsafeIn(line, ["key-id-0001"])).toBeNull()
    expect(line).not.toContain(test.ticker)
    expect(logged(test, `info: ${line}`)).toBe(true)
    expect(test.recorder.health().nightly).toEqual({ day: "2027-01-05", line })

    const wanted = [
      "report.json",
      `${FAMILY}.markets.json.gz`,
      `${FAMILY}.candles.ndjson.gz`,
    ].map((file) => nightlyName("2027-01-05", file))
    await until(async () => {
      const files = (await test.manifest(test.second))?.files ?? []
      return wanted.every((name) =>
        files.some(
          (file) =>
            file.name === name && file.copies.primary && file.copies.second
        )
      )
    }, "the nightly files to be copied twice")
    // The trade was recorded, so its market is not among those that differ.
    const report = JSON.parse(
      new TextDecoder().decode(
        (await test.primary.read(wanted[0] ?? "")) ?? undefined
      )
    ) as { findings: { kind: string }[] }
    expect(report.findings.map(({ kind }) => kind)).not.toContain("trades")
    expect(report.findings.map(({ kind }) => kind)).not.toContain("markets")

    // It does not run twice for the same day.
    test.clock.jump(2 * HOUR)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(test.posted).toHaveLength(1)

    // A restart, as after every update, does not forget the line.
    await test.recorder.stop("it was told to with SIGTERM")
    const next = await test.again()
    expect(next.health().nightly).toEqual({ day: "2027-01-05", line })
  }, 60_000)

  it("does not run before the first day of recording is over", async () => {
    const test = await run()
    await flowing(test)
    test.clock.jump(2 * MINUTE)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(existsSync(join(test.dataDir, "status", "nightly.txt"))).toBe(false)
    expect(test.recorder.health().nightly).toBeNull()
  })
})

describe("an index that Kalshi does not send", () => {
  it("is a note in health for a coin that was added, so an update at the server is not taken back for it", async () => {
    const test = await run({ indexIds: { BTC: "BRTI", NEAR: "NEARUSD_RTI" } })
    await flowing(test)
    test.clock.jump(6_000)
    const at = test.clock.now()
    test.exchange.index(64_001, at)
    await until(
      () => only(test.wal("INDEX"), "index").at(-1)?.ts === at,
      "Bitcoin's reading"
    )
    // `comes_up` in deploy/aws/ktrader-recorder.sh reads `ok`.
    expect(test.recorder.health()).toMatchObject({
      ok: true,
      problems: [],
      notes: [
        "The official index of NEAR is not arriving. The order books are recorded all the same.",
      ],
      index: { NEAR: null },
    })
  })
})

describe("exchanges this project may not use", () => {
  const gemini: Exchange = {
    id: "gemini",
    label: "Gemini",
    url: "wss://api.gemini.com/v2/marketdata",
    subscribe: [],
    silenceMs: 10_000,
    read: () => null,
  }

  it("refuses to start with one, connects to nothing and gives the lock back", async () => {
    const test = await run()
    await test.recorder.stop("it was told to with SIGTERM")
    const made = test.sockets.length
    const dataDir = join(tempFolder(), "data")
    const sockets = fakeSockets()
    const start = (spotExchanges?: () => Exchange[]): Promise<Recorder> =>
      Recorder.start({
        config: {
          credentials: test.exchange.credentials,
          dataDir,
          primary: test.primary,
          second: null,
          families: [FAMILY],
          extraFamilies: [],
          coins: ["BTC"],
          indexIds: { BTC: "BRTI" },
          flushMs: 20,
          minFreeBytes: MB,
          lowFreeBytes: MB,
          verifyMs: 0,
          listMs: 5 * MINUTE,
          nightlyUtcHour: 6,
          notifyUrl: null,
          notifyTopic: null,
          healthPort: 0,
          copyFrom: null,
          healthStore: null,
          restPerSecond: 30,
        },
        socketUrl: test.exchange.hosts.socket,
        rest: test.rest,
        clock: liveClock(test.clock),
        log: () => undefined,
        freeBytes: () => Promise.resolve(null),
        random: () => 0.5,
        WebSocket: sockets.WebSocket,
        spotExchanges,
        timing: PATIENT,
      })
    const connections = test.exchange.connections
    await expect(start(() => [gemini])).rejects.toThrow(ForbiddenSourceError)
    await expect(start(() => [gemini])).rejects.toThrow(
      "Prices from gemini must never be recorded. Remove it from the recorder's setup."
    )
    expect(sockets.made).toEqual([])
    expect(test.sockets).toHaveLength(made)
    expect(test.exchange.connections).toBe(connections)
    expect(existsSync(join(dataDir, "lock"))).toBe(false)

    // With the allowed exchanges the same folder starts fine.
    const recorder = await start()
    await recorder.stop("it was told to with SIGTERM")
    expect(sockets.made.map(({ url }) => url).sort()).toEqual([
      "wss://ws.bitstamp.net",
      KRAKEN,
    ])
  })

  it("throws away a line that names one, whoever tried to write it", async () => {
    const test = await run()
    await flowing(test)
    // Past every other guard, straight to the last one.
    const { write } = test.recorder as unknown as {
      write: (stream: string, line: Line) => void
    }
    for (const venue of ["gemini", "bullish", "crypto.com", "binance"])
      write("SPOT", {
        t: "spot",
        ts: test.clock.now(),
        seenTs: test.clock.now(),
        venue,
        coin: "BTC",
        bid: 1,
        ask: 2,
        last: null,
      })
    await test.recorder.settled()
    expect(
      new Set(only(test.wal("SPOT"), "spot").map(({ venue }) => venue))
    ).toEqual(new Set(["kraken"]))
    expect(
      readFileSync(
        join(test.dataDir, "wal", `2027-01-05T17.SPOT.ndjson`),
        "utf8"
      )
    ).not.toMatch(/gemini|bullish|crypto\.com|binance/)
    expect(
      logged(
        test,
        "error: A line was thrown away: Prices from gemini must never be recorded or read. Delete what holds them."
      )
    ).toBe(true)
    expect(test.recorder.health().ok).toBe(true)
  })
})

describe("the fast feeds beside it", () => {
  it("shows them in health, and stays healthy when they are down", async () => {
    const note = "The fast feeds are not recorded: their process is down."
    const test = await run(
      {},
      {
        fast: () => ({
          spot: { "coinbase:BTC": null },
          notes: [note],
          fast: { running: false, starts: 7, status: null },
        }),
      }
    )
    await flowing(test)
    const health = test.recorder.health()
    expect(health.ok).toBe(true)
    expect(health.problems).toEqual([])
    expect(health.notes).toContain(note)
    expect(health.spot).toMatchObject({
      "kraken:BTC": expect.any(Number) as number,
      "coinbase:BTC": null,
    })
    expect(health.fast).toMatchObject({ running: false, starts: 7 })
  })
})
