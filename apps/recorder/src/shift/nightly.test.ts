import { afterAll, beforeAll, describe, expect, it } from "vitest"

import type { Manifest } from "../archive"
import { DAY, dayStart, HOUR, MINUTE, nightlyName } from "../format"
import { fakeRest } from "../testing/fake-rest"
import type { FakeMarket, FakeRest } from "../testing/fake-rest"
import { cleanFolders, tempFolder } from "../testing/files"
import { readHealth } from "./health"
import { dueDay, NIGHTLY_STATUS, nightlyOnStores } from "./nightly"
import type { NightlyOutcome, StoredNightlyOptions } from "./nightly"
import { manifestOf, packHours } from "./packer"
import { PARTS, statusName } from "./parts"
import { follow, gap, reading, resume } from "./testing/lines"
import { breakable, namesIn, putParts } from "./testing/parts"
import type { Breakable } from "./testing/parts"

const DAY_NAME = "2027-01-05"
const NEXT_DAY = "2027-01-06"
const T = dayStart(DAY_NAME)
const FAMILY = "KXBTC15M"
const KEYS = ["kraken:BTC", "bitstamp:BTC"]
const NOW = T + DAY + 6 * HOUR + 10 * MINUTE

/** Three markets of the day: the first, one at noon and the last, whose end falls into the next day's file. */
const MARKETS: FakeMarket[] = [
  {
    ticker: `${FAMILY}-27JAN050015-15`,
    openTs: T,
    closeTs: T + 15 * MINUTE,
    result: "yes",
    trades: [
      { ts: T + 60_500, qty: 300 },
      { ts: T + 61_000, qty: 100 },
    ],
  },
  {
    ticker: `${FAMILY}-27JAN051215-15`,
    openTs: T + 12 * HOUR,
    closeTs: T + 12 * HOUR + 15 * MINUTE,
    result: "no",
    trades: [{ ts: T + 12 * HOUR + 10 * MINUTE, qty: 250 }],
  },
  {
    ticker: `${FAMILY}-27JAN060000-00`,
    openTs: T + DAY - 15 * MINUTE,
    closeTs: T + DAY,
    result: "yes",
    // The last one happened just before midnight and arrived just after.
    trades: [
      { ts: T + DAY - 10 * MINUTE, qty: 500 },
      { ts: T + DAY - 100, qty: 700 },
    ],
  },
]

const text = (line: object): string => JSON.stringify(line)

/** Everything that happened from the evening before until two hours into the next day, by stream. */
function happened(): Record<string, string[]> {
  const stamped = (ts: number, late = 40) => ({
    ts,
    seenTs: ts + late,
    sentTs: ts + late - 10,
    seq: null,
  })
  const family: string[] = []
  for (const market of MARKETS) {
    family.push(follow(market.openTs, market.ticker))
    for (const [i, { ts, qty }] of market.trades.entries())
      family.push(
        text({
          t: "trade",
          ...stamped(ts, 150),
          msg: {
            market_ticker: market.ticker,
            trade_id: `${market.ticker}-${i}`,
            count_fp: (qty / 100).toFixed(2),
            yes_price_dollars: "0.5000",
          },
        })
      )
    family.push(
      text({
        t: "market",
        ...stamped(market.closeTs + 30_000),
        type: "market_lifecycle_v2",
        msg: {
          event_type: "determined",
          market_ticker: market.ticker,
          result: market.result,
        },
      })
    )
  }
  const index: string[] = []
  for (let ts = T - 2 * HOUR; ts < T + DAY + 2 * HOUR; ts += 1_000)
    index.push(reading(ts + 40, "BTC", ts, 60_000))
  const spot: string[] = []
  for (
    let ts = T - 2 * HOUR + MINUTE;
    ts < T + DAY + 2 * HOUR;
    ts += 4 * MINUTE
  )
    for (const key of KEYS) {
      const [venue = "", coin = ""] = key.split(":")
      spot.push(
        text({
          t: "spot",
          ts,
          seenTs: ts + 20,
          venue,
          coin,
          bid: 1,
          ask: 2,
          last: null,
        })
      )
    }
  const bySeen = (a: string, b: string): number =>
    (JSON.parse(a) as { seenTs: number }).seenTs -
    (JSON.parse(b) as { seenTs: number }).seenTs
  return { [FAMILY]: family.sort(bySeen), INDEX: index, SPOT: spot }
}

/**
 * Records all of it with shifts: one begins five minutes before every hour and
 * lasts seventy minutes, so each overlaps the next by ten. `skip` leaves one out.
 */
async function recordWithShifts(skip?: number): Promise<{
  primary: Breakable
  second: Breakable
  /** What the packer said is not packed yet. */
  waiting: string[]
}> {
  const primary = breakable()
  const second = breakable()
  const all = happened()
  for (let hour = -2; hour <= 25; hour++) {
    if (hour === skip) continue
    const startedTs = T + hour * HOUR - 5 * MINUTE
    const endTs = startedTs + 70 * MINUTE
    const id = `${new Date(startedTs).toISOString().replace(/[-:.]/g, "")}s${String(hour + 10).padStart(3, "0")}`
    const mine = (stream: string): string[] =>
      (all[stream] ?? []).filter((line) => {
        const { seenTs } = JSON.parse(line) as { seenTs: number }
        return seenTs >= startedTs && seenTs <= endTs
      })
    const cuts = [startedTs + 20 * MINUTE, startedTs + 45 * MINUTE, endTs]
    await putParts(primary, FAMILY, {
      id,
      startedTs,
      lines: [
        gap(startedTs, "restart-first", "restart", null),
        resume(startedTs + 900, "restart-first"),
        ...mine(FAMILY),
      ],
      cuts,
    })
    const index = mine("INDEX")
    const firstIndex = (JSON.parse(index[0] ?? "{}") as { seenTs: number })
      .seenTs
    await putParts(primary, "INDEX", {
      id,
      startedTs,
      lines: [
        gap(startedTs, `i-${id}`, "restart", null, "BTC"),
        resume(firstIndex, `i-${id}`),
        ...index,
      ],
      cuts,
      provenTs: null,
    })
    const spot = mine("SPOT")
    const firstSpot = (JSON.parse(spot[0] ?? "{}") as { seenTs: number }).seenTs
    await putParts(primary, "SPOT", {
      id,
      startedTs,
      lines: [
        ...KEYS.map((key) => gap(startedTs, `s-${key}`, "restart", null, key)),
        ...KEYS.map((key) => resume(firstSpot, `s-${key}`)),
        ...spot,
      ],
      cuts,
      provenTs: null,
    })
  }
  // A shift is at work while the packer runs, as always.
  await putParts(primary, FAMILY, {
    id: "20270106T060500000Zworks",
    startedTs: NOW - 5 * MINUTE,
    lines: [gap(NOW - 5 * MINUTE, "restart-first", "restart", null)],
    cuts: [NOW - MINUTE],
    ended: false,
  })
  const report = await packHours({
    primary,
    second,
    now: () => NOW,
    log: () => undefined,
    deadline: Infinity,
  })
  expect(report.problems).toEqual([])
  // Only the hour that is being recorded waits.
  expect(report.waiting).toEqual([`${FAMILY} 2027-01-06T06`])
  return { primary, second, waiting: report.waiting }
}

interface Checked {
  outcome: NightlyOutcome
  rest: FakeRest
  posted: string[]
  logs: string[]
}

async function check(
  stores: { primary: Breakable; second: Breakable | null; waiting?: string[] },
  more: { waiting?: string[]; now?: number; url?: string | null } = {}
): Promise<Checked> {
  const rest = fakeRest({ [FAMILY]: structuredClone(MARKETS) })
  const posted: string[] = []
  const logs: string[] = []
  const outcome = await nightlyOnStores({
    ...stores,
    families: [FAMILY],
    coins: ["BTC"],
    spot: KEYS,
    rest: rest.rest,
    tmpDir: tempFolder(),
    waiting: more.waiting ?? stores.waiting ?? [],
    notify: {
      url: more.url === undefined ? "https://hooks.example/abc" : more.url,
      topic: null,
      secrets: ["https://hooks.example/abc"],
      fetch: (_url, init) => {
        posted.push(typeof init?.body === "string" ? init.body : "")
        return Promise.resolve(new Response("ok"))
      },
      sleep: () => Promise.resolve(),
    },
    now: () => more.now ?? NOW,
    log: (level, message) => logs.push(`${level}: ${message}`),
  })
  return { outcome, rest, posted, logs }
}

let clean: { primary: Breakable; second: Breakable; waiting: string[] }

beforeAll(async () => {
  clean = await recordWithShifts()
}, 240_000)
afterAll(cleanFolders)

describe("the nightly check on a day that was packed from shifts", () => {
  it("is due for the day before, from six in the morning (UTC)", () => {
    expect(dueDay(T + DAY + 6 * HOUR)).toBe(DAY_NAME)
    expect(dueDay(T + DAY + 6 * HOUR - 1)).toBe("2027-01-04")
    expect(dueDay(T + 2 * DAY + 5 * HOUR)).toBe(DAY_NAME)
  })

  it("finds the day complete, saves what it fetched in both stores and sends its line", async () => {
    const { primary, second } = clean
    const manifest = (await manifestOf(primary, DAY_NAME)) as Manifest
    // Every hour of every stream is there, without a gap, in two copies.
    expect(manifest.files).toHaveLength(72)
    expect(manifest.files.flatMap(({ stats }) => stats?.gaps ?? [])).toEqual([])
    // Only the part of the shift that is at work is left.
    expect(await namesIn(primary, `${PARTS}/`)).toHaveLength(1)

    const { outcome, posted, rest } = await check(clean)
    const line =
      "ktrader recorder 2027-01-05: complete. 72 files for 3 streams, two copies each."
    expect(outcome).toEqual({
      day: DAY_NAME,
      ran: true,
      line,
      posted: true,
      why: null,
    })
    expect(posted).toEqual([JSON.stringify({ text: line })])
    expect(rest.calls.length).toBeGreaterThan(0)

    const saved = [
      "KXBTC15M.markets.json.gz",
      "KXBTC15M.candles.ndjson.gz",
      "report.json",
    ].map((file) => nightlyName(DAY_NAME, file))
    for (const store of [primary, second]) {
      const entries = (await manifestOf(store, DAY_NAME))?.files ?? []
      for (const name of saved) {
        expect((await store.read(name))?.body.length).toBeGreaterThan(0)
        expect(entries.find((entry) => entry.name === name)).toMatchObject({
          kind: "nightly",
          copies: { primary: true, second: true },
        })
      }
      // The hours are still listed, untouched.
      expect(entries.filter(({ kind }) => kind === "hour")).toHaveLength(72)
    }
    const report = JSON.parse(
      new TextDecoder().decode(
        (await primary.read(nightlyName(DAY_NAME, "report.json")))?.body
      )
    ) as { complete: boolean; findings: unknown[]; files: number }
    expect(report).toMatchObject({ complete: true, findings: [], files: 72 })

    // The health answer finds the line in the store.
    const status = JSON.parse(
      new TextDecoder().decode((await primary.read(NIGHTLY_STATUS))?.body)
    ) as object
    expect(status).toEqual({
      day: DAY_NAME,
      line,
      checkedTs: NOW,
      complete: true,
      posted: true,
    })

    // It runs once a day: the next call asks Kalshi nothing.
    const again = await check(clean)
    expect(again.outcome).toEqual({
      day: DAY_NAME,
      ran: false,
      line: null,
      posted: null,
      why: "The check for 2027-01-05 ran before.",
    })
    expect(again.rest.calls).toEqual([])
    expect(again.posted).toEqual([])
  }, 60_000)

  it("says what is missing when one shift never ran", async () => {
    // Without the shift from 11:55 to 13:05 nobody recorded from 12:05 to 12:55.
    const stores = await recordWithShifts(12)
    const { outcome } = await check(stores)
    expect(outcome.ran).toBe(true)
    expect(outcome.line).toBe(
      "ktrader recorder 2027-01-05: missing. KXBTC15M: 1 gap, 50 min (restart); trades differ in 1 market (1 trade fewer recorded than Kalshi lists). INDEX: 1 gap, 50 min (restart); BTC has 96.5% of the day's seconds. SPOT: 1 gap, 52 min (restart); kraken BTC was quiet for 56 min and bitstamp BTC was quiet for 56 min."
    )
  }, 240_000)

  it("waits while hours of the day are not packed yet", async () => {
    const { outcome, rest } = await check(clean, {
      now: NOW + DAY,
      waiting: [
        `${FAMILY} ${NEXT_DAY}T23`,
        "INDEX 2027-01-07T00",
        // The hour that is being recorded right now always waits. It does not hold the check up.
        `${FAMILY} 2027-01-07T06`,
      ],
    })
    expect(outcome).toMatchObject({
      day: NEXT_DAY,
      ran: false,
      why: "2 hours up to 2027-01-07T00 are not packed yet. The check for 2027-01-06 waits for them.",
    })
    expect(rest.calls).toEqual([])
  })

  it("does not wait for the hours that are being recorded now", async () => {
    const outcome = await nightlyOnStores({
      ...clean,
      families: [FAMILY],
      coins: ["BTC"],
      spot: KEYS,
      rest: fakeRest({}).rest,
      tmpDir: tempFolder(),
      waiting: [`${FAMILY} 2027-01-07T01`, "SPOT 2027-01-07T06"],
      notify: {
        url: null,
        topic: null,
        secrets: [],
        fetch: () => Promise.reject(new Error("nothing is sent")),
        sleep: () => Promise.resolve(),
      },
      // It got as far as asking for its turn.
      turn: () => Promise.resolve(null),
      now: () => NOW + DAY,
      log: () => undefined,
    })
    expect(outcome.why).toBe(
      "Another job is reading from Kalshi in bulk right now. The check for 2027-01-06 runs with the next pack job."
    )
  })

  it("waits for its turn when another job reads from Kalshi in bulk, and gives the turn back", async () => {
    const stores = await recordWithShifts()
    const turns: string[] = []
    const run = (turn: StoredNightlyOptions["turn"]): Promise<NightlyOutcome> =>
      nightlyOnStores({
        ...stores,
        families: [FAMILY],
        coins: ["BTC"],
        spot: KEYS,
        rest: fakeRest({ [FAMILY]: structuredClone(MARKETS) }).rest,
        tmpDir: tempFolder(),
        waiting: [],
        notify: {
          url: null,
          topic: null,
          secrets: [],
          fetch: () => Promise.reject(new Error("nothing is sent")),
          sleep: () => Promise.resolve(),
        },
        turn,
        now: () => NOW,
        log: () => undefined,
      })
    const busy = await run(() => {
      turns.push("asked")
      return Promise.resolve(null)
    })
    expect(busy).toMatchObject({
      ran: false,
      why: "Another job is reading from Kalshi in bulk right now. The check for 2027-01-05 runs with the next pack job.",
    })
    const free = await run(() => {
      turns.push("asked")
      return Promise.resolve(() => {
        turns.push("given back")
        return Promise.resolve()
      })
    })
    expect(free.ran).toBe(true)
    expect(turns).toEqual(["asked", "asked", "given back"])
    // A check that has run does not ask for a turn again.
    const again = await run(() => Promise.reject(new Error("not asked")))
    expect(again.why).toBe("The check for 2027-01-05 ran before.")
  }, 240_000)

  it("has nothing to check before the first day that was packed", async () => {
    const { outcome, rest } = await check(clean, { now: T - DAY + 7 * HOUR })
    expect(outcome).toMatchObject({
      day: "2027-01-03",
      ran: false,
      why: "Nothing was packed on 2027-01-03 or before it, so there is nothing to check.",
    })
    expect(rest.calls).toEqual([])
    const empty = { primary: breakable(), second: null }
    expect((await check(empty)).outcome.ran).toBe(false)
  })

  it("says in its line when there is one copy only", async () => {
    const { primary, waiting } = await recordWithShifts()
    const { outcome } = await check(
      { primary, second: null, waiting },
      { url: null }
    )
    expect(outcome.posted).toBeNull()
    expect(outcome.line).toBe(
      "ktrader recorder 2027-01-05: complete. 72 files for 3 streams, one copy each."
    )
  }, 240_000)
})

describe("the health facts", () => {
  it("counts packed hours, gaps, parts that wait and shifts that are alive", async () => {
    const { primary } = clean
    const facts = await readHealth(primary, [FAMILY, "INDEX", "SPOT"], NOW)
    expect(facts.checkedTs).toBe(NOW)
    expect(facts.shifts).toEqual([])
    // The last shift ended five minutes into the third hour of the next day. Nothing was recorded after it.
    for (const stream of facts.streams) {
      const isFamily = stream.stream === FAMILY
      expect(stream).toMatchObject({
        shiftsAlive: 0,
        newestPartAgeMs: null,
        // One part of the contracts waits, of the hour that is not over.
        partsWaiting: isFamily ? 1 : 0,
        hoursWaiting: isFamily ? ["2027-01-06T06"] : [],
        hoursWithOneCopy: 0,
      })
      expect(stream.hoursPacked).toBe(21)
      expect(stream.hoursMissing).toEqual([
        "2027-01-06T03",
        "2027-01-06T04",
        "2027-01-06T05",
      ])
    }
    expect(facts.streams.map(({ hoursWithGaps }) => hoursWithGaps)).toEqual([
      1, 1, 1,
    ])

    // Two shifts are at work, a third died a while ago, and parts of this hour wait.
    const status = (shift: string, beatTs: number, ended = false): string =>
      JSON.stringify({
        shift,
        startedTs: beatTs - 5 * MINUTE,
        endTs: beatTs + 6 * MINUTE,
        beatTs,
        ended,
        connected: true,
        markets: 3,
        streams: {
          [FAMILY]: { parts: 20, lines: 900, partTs: beatTs - 1 },
          INDEX: { parts: 20, lines: 300, partTs: beatTs - 1 },
        },
        failedWrites: 1,
        problems: ["Kalshi refused the connection."],
      })
    const ids = ["20270106T060000000Zaaaa", "20270106T060500000Zbbbb"]
    const dead = "20270106T055500000Zdead"
    await primary.write(
      statusName(ids[0] ?? ""),
      status(ids[0] ?? "", NOW - 4_000)
    )
    await primary.write(
      statusName(ids[1] ?? ""),
      status(ids[1] ?? "", NOW - 9_000)
    )
    await primary.write(statusName(dead), status(dead, NOW - 5 * MINUTE))
    await primary.write(
      statusName("20270105T060500000Zolds"),
      status("20270105T060500000Zolds", NOW - DAY)
    )
    await putParts(primary, FAMILY, {
      id: ids[0] ?? "",
      startedTs: NOW - 5 * MINUTE,
      lines: [],
      cuts: [NOW - 60_000, NOW - 4_000],
    })
    const busy = await readHealth(primary, [FAMILY, "INDEX", "SPOT"], NOW)
    // In the order they began: the note of each says when.
    expect(busy.shifts.map(({ shift, alive }) => [shift, alive])).toEqual([
      [dead, false],
      [ids[1], true],
      [ids[0], true],
    ])
    expect(busy.shifts[2]).toMatchObject({
      connected: true,
      markets: 3,
      failedWrites: 1,
      problems: ["Kalshi refused the connection."],
    })
    const [family, index, spot] = busy.streams
    expect(family).toMatchObject({
      shiftsAlive: 2,
      newestPartAgeMs: 4_001,
      partsWaiting: 3,
      hoursWaiting: ["2027-01-06T06"],
    })
    expect(index).toMatchObject({ shiftsAlive: 2, partsWaiting: 0 })
    // No shift writes parts of the exchange prices: that shows.
    expect(spot).toMatchObject({ shiftsAlive: 0, newestPartAgeMs: null })
    expect(busy.nightly?.day).toBe(DAY_NAME)
    for (const name of [
      statusName(ids[0] ?? ""),
      statusName(ids[1] ?? ""),
      statusName(dead),
    ])
      await primary.remove([name])
  })
})
