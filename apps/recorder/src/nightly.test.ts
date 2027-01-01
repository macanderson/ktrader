import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { gunzipSync } from "node:zlib"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import type { Manifest } from "./archive"
import { FAMILIES, INDEX_COINS, MORE_FAMILIES, rests } from "./families"
import { DAY, dayStart, HOUR, MINUTE, nightlyName } from "./format"
import type { Line } from "./format"
import { gapFindings, runNightly, span } from "./nightly"
import type { NightlyOptions, NightlyReport } from "./nightly"
import { unsafeIn } from "./notify"
import { hourCounter } from "./pack"
import type { GapStat, HourStats } from "./pack"
import { fakeRest } from "./testing/fake-rest"
import type { FakeMarket, FakeRest } from "./testing/fake-rest"
import { cleanFolders, tempFolder } from "./testing/files"
import { recording } from "./testing/stored"
import type { Recording } from "./testing/stored"

const DAY_NAME = "2027-01-05"
const NEXT_DAY = "2027-01-06"
const T = dayStart(DAY_NAME)
const FAMILY = "KXBTC15M"
const KEYS = ["kraken:BTC", "bitstamp:BTC"]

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
    trades: [{ ts: T + 12 * HOUR + 5 * MINUTE, qty: 250 }],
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

/** A whole day as the recorder would have written it. */
function linesOfDay(): [string, Line][] {
  const lines: [string, Line][] = []
  const stamped = (ts: number, late = 40) => ({
    ts,
    seenTs: ts + late,
    sentTs: ts + late - 10,
    seq: 1,
  })
  for (const market of MARKETS) {
    lines.push([
      FAMILY,
      {
        t: "follow",
        ts: null,
        seenTs: market.openTs,
        ticker: market.ticker,
        openTs: market.openTs,
        closeTs: market.closeTs,
      },
    ])
    for (const [i, { ts, qty }] of market.trades.entries())
      lines.push([
        FAMILY,
        {
          t: "trade",
          // The last trade of the day arrives in the next day's first file.
          ...stamped(ts, 150),
          msg: {
            market_ticker: market.ticker,
            trade_id: `${market.ticker}-${i}`,
            count_fp: (qty / 100).toFixed(2),
            yes_price_dollars: "0.5000",
          },
        },
      ])
    lines.push([
      FAMILY,
      {
        t: "market",
        ...stamped(market.closeTs + 30_000),
        type: "market_lifecycle_v2",
        msg: {
          event_type: "determined",
          market_ticker: market.ticker,
          result: market.result,
        },
      },
    ])
  }
  // The official index once a second, and prices from both exchanges every four minutes.
  for (let ts = T; ts < T + DAY; ts += 1_000)
    lines.push(["INDEX", { t: "index", ...stamped(ts), msg: {}, coin: "BTC" }])
  for (let ts = T + MINUTE; ts < T + DAY; ts += 4 * MINUTE)
    for (const key of KEYS) {
      const [venue = "", coin = ""] = key.split(":")
      lines.push([
        "SPOT",
        {
          t: "spot",
          ts,
          seenTs: ts + 20,
          venue,
          coin,
          bid: 1,
          ask: 2,
          last: null,
        },
      ])
    }
  return lines
}

let recorded: Recording

beforeAll(async () => {
  recorded = await recording([FAMILY, "INDEX", "SPOT"], `${DAY_NAME}T00`)
  await recorded.record(linesOfDay(), `${NEXT_DAY}T01`)
}, 120_000)
afterAll(cleanFolders)

interface Checked {
  report: NightlyReport
  rest: FakeRest
  saved: string[]
  logs: string[]
  dir: string
  /** What was saved under a name, unpacked. */
  file: (name: string) => string
}

/** Runs the check on the recorded day, after `change` altered what Kalshi says or what the manifests hold. */
async function check(
  change: {
    rest?: (rest: FakeRest) => void
    manifest?: (manifest: Manifest, day: string) => void
    options?: Partial<NightlyOptions>
  } = {}
): Promise<Checked> {
  const rest = fakeRest({ [FAMILY]: structuredClone(MARKETS) })
  change.rest?.(rest)
  const saved: string[] = []
  const logs: string[] = []
  const dir = tempFolder()
  const report = await runNightly({
    day: DAY_NAME,
    families: [FAMILY],
    coins: ["BTC"],
    spot: KEYS,
    rest: rest.rest,
    manifest: async (day) => {
      const manifest = structuredClone(await recorded.archive.manifest(day))
      if (manifest) change.manifest?.(manifest, day)
      return manifest
    },
    dir,
    save: (name) => {
      saved.push(name)
      return Promise.resolve()
    },
    hasSecondCopy: true,
    now: () => T + DAY + 6 * HOUR,
    log: (level, message) => logs.push(`${level}: ${message}`),
    ...change.options,
  })
  return {
    report,
    rest,
    saved,
    logs,
    dir,
    file: (name) => {
      const body = readFileSync(join(dir, name))
      return (name.endsWith(".gz") ? gunzipSync(body) : body).toString("utf8")
    },
  }
}

/** Changes the entries of one stream on the day. */
const entriesOf =
  (stream: string, edit: (entry: Manifest["files"][number]) => void) =>
  (manifest: Manifest, day: string): void => {
    if (day !== DAY_NAME) return
    for (const entry of manifest.files) if (entry.stream === stream) edit(entry)
  }

/** Another recorded family: every hour has a file, with nothing in it but what `stats` adds. */
const withFamily =
  (stream: string, stats: Partial<HourStats> = {}) =>
  (manifest: Manifest): void => {
    const others = manifest.files.filter((entry) => entry.stream === FAMILY)
    for (const entry of others)
      manifest.files.push({
        ...entry,
        name: entry.name.replace(FAMILY, stream),
        stream,
        stats: entry.stats && {
          ...entry.stats,
          gaps: [],
          markets: [],
          trades: {},
          results: {},
          ...stats,
        },
      })
  }

const gap = (
  id: string,
  fromTs: number,
  toTs: number | null,
  cause: GapStat["cause"] = "lost connection",
  scope?: string
): GapStat => ({ id, seenTs: fromTs + 500, cause, fromTs, toTs, scope })

const hourOfDay = (hour: number): string =>
  `${DAY_NAME}T${String(hour).padStart(2, "0")}`

describe("a day on which nothing is missing", () => {
  it("is reported as complete in one line", async () => {
    const { report } = await check()
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: complete. 72 files for 3 streams, two copies each."
    )
    expect(report).toMatchObject({
      day: DAY_NAME,
      complete: true,
      findings: [],
      notes: [],
      files: 72,
      checkedTs: T + DAY + 6 * HOUR,
    })
    // A header and an end in each file, 86,400 readings, 720 prices, 3 markets, and the
    // 4 trades and 2 results that arrived before midnight.
    expect(report.lines).toBe(72 * 2 + 86_400 + 720 + 3 + 4 + 2)
  })

  it("saves the markets, the minute prices and its own findings next to the day's files", async () => {
    const { saved, file, rest } = await check()
    expect(saved).toEqual([
      nightlyName(DAY_NAME, "KXBTC15M.markets.json.gz"),
      nightlyName(DAY_NAME, "KXBTC15M.candles.ndjson.gz"),
      nightlyName(DAY_NAME, "report.json"),
    ])
    const [markets, candles, report] = saved.map(file)
    expect(
      (JSON.parse(markets ?? "") as { ticker: string; result: string }[]).map(
        ({ ticker, result }) => [ticker, result]
      )
    ).toEqual(MARKETS.map(({ ticker, result }) => [ticker, result]))
    const minutes = (candles ?? "")
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { ticker: string; candles: { qty: number }[] }
      )
    expect(
      minutes.map(({ ticker, candles: all }) => [
        ticker,
        all.map(({ qty }) => qty),
      ])
    ).toEqual([
      [MARKETS[0]?.ticker, [400]],
      [MARKETS[1]?.ticker, [250]],
      [MARKETS[2]?.ticker, [500, 700]],
    ])
    expect(JSON.parse(report ?? "")).toMatchObject({
      complete: true,
      line: expect.stringContaining("complete") as string,
    })
    // One list and three requests for minute prices. No trade lists: every volume matched.
    expect(rest.calls.map((call) => call.split(" ")[0])).toEqual([
      "list",
      "candles",
      "candles",
      "candles",
    ])
  })

  it("asks Kalshi for the markets that closed on the day or up to eight days later", async () => {
    const { rest, report } = await check({
      rest: ({ markets }) => {
        // Closed the day before: not this day's business.
        markets.get(FAMILY)?.push({
          ticker: `${FAMILY}-EARLIER`,
          openTs: T - HOUR,
          closeTs: T - 1_000,
          trades: [{ ts: T - 2_000, qty: 100 }],
        })
        // Opens the next day: listed, but not active on this one.
        markets.get(FAMILY)?.push({
          ticker: `${FAMILY}-LATER`,
          openTs: T + DAY,
          closeTs: T + DAY + 15 * MINUTE,
          trades: [],
        })
      },
    })
    expect(report.complete).toBe(true)
    expect(rest.calls[0]).toBe(`list ${FAMILY}`)
  })

  it("says one copy each when the owner keeps no second copy", async () => {
    const { report } = await check({
      options: { hasSecondCopy: false },
      manifest: (manifest) => {
        for (const entry of manifest.files) entry.copies.second = false
      },
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: complete. 72 files for 3 streams, one copy each."
    )
  })

  it("saves minute prices and results of other families without checking them", async () => {
    const { report, saved, logs } = await check({
      options: { extraFamilies: ["KXDOGE15M", "KXBROKEN"] },
      rest: ({ markets, failing }) => {
        markets.set("KXDOGE15M", [
          {
            ticker: "KXDOGE15M-27JAN051215-15",
            openTs: T + HOUR,
            closeTs: T + HOUR + 15 * MINUTE,
            trades: [{ ts: T + HOUR + 1_000, qty: 100 }],
          },
        ])
        failing.add("list KXBROKEN")
      },
    })
    expect(report.complete).toBe(true)
    expect(saved).toContain(
      nightlyName(DAY_NAME, "KXDOGE15M.candles.ndjson.gz")
    )
    expect(logs).toEqual([
      "warn: The nightly check could not save KXBROKEN: Kalshi answered 503 to list.",
    ])
  })
})

describe("what the line says is missing", () => {
  it("names the hours that were not recorded", async () => {
    const { report } = await check({
      manifest: (manifest, day) => {
        if (day !== DAY_NAME) return
        manifest.files = manifest.files.filter(
          ({ stream, hour }) =>
            stream !== FAMILY ||
            ![hourOfDay(3), hourOfDay(4)].includes(hour ?? "")
        )
      },
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. KXBTC15M: hours 03 and 04 not recorded."
    )
    expect(report.findings).toEqual([
      {
        stream: FAMILY,
        kind: "hours",
        text: "hours 03 and 04 not recorded",
        details: [hourOfDay(3), hourOfDay(4)],
      },
    ])
    expect(report.complete).toBe(false)
  })

  it("keeps a long list of hours short", async () => {
    const { report } = await check({
      manifest: (manifest, day) => {
        if (day !== DAY_NAME) return
        manifest.files = manifest.files.filter(
          ({ stream, hour = "" }) => stream !== "SPOT" || hour < hourOfDay(18)
        )
      },
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. SPOT: hours 18, 19 and 4 more not recorded."
    )
  })

  it("says so when a stream was not recorded at all, or when there is no manifest", async () => {
    const one = await check({
      manifest: (manifest, day) => {
        if (day !== DAY_NAME) return
        manifest.files = manifest.files.filter(
          ({ stream }) => stream !== "INDEX"
        )
      },
    })
    expect(one.report.line).toBe(
      "ktrader recorder 2027-01-05: missing. INDEX: nothing was recorded."
    )
    const none = await check({
      options: { manifest: () => Promise.resolve(null) },
    })
    expect(none.report.line).toBe(
      "ktrader recorder 2027-01-05: missing. KXBTC15M: nothing was recorded; 3 markets never recorded; trades differ in 3 markets (5 trades fewer recorded than Kalshi lists). INDEX: nothing was recorded. SPOT: nothing was recorded."
    )
  })

  it("names an hour that stops short", async () => {
    const { report } = await check({
      manifest: entriesOf("SPOT", (entry) => {
        if (entry.hour === hourOfDay(7) && entry.stats)
          entry.stats.ended = false
      }),
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. SPOT: hour 07 stops short."
    )
  })

  it("adds up the gaps, each once, with their causes", async () => {
    const { report } = await check({
      manifest: entriesOf(FAMILY, (entry) => {
        if (!entry.stats) return
        if (entry.hour === hourOfDay(5))
          entry.stats.gaps = [
            gap("a", T + 5 * HOUR + 60_000, T + 5 * HOUR + 155_000),
            // One market's book inside the same stretch: not counted twice.
            gap(
              "b",
              T + 5 * HOUR + 70_000,
              T + 5 * HOUR + 90_000,
              "book mismatch",
              "X"
            ),
            // Still open when the hour ended. The next file repeats it and closes it.
            gap("c", T + 6 * HOUR - 30_000, null, "sequence gap"),
          ]
        if (entry.hour === hourOfDay(6))
          entry.stats.gaps = [
            gap(
              "c",
              T + 6 * HOUR - 30_000,
              T + 6 * HOUR + 30_000,
              "sequence gap"
            ),
          ]
      }),
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. KXBTC15M: 2 gaps, 3 min (lost connection, book mismatch, sequence gap)."
    )
  })

  it("counts a gap that never ended up to the end of its last file, and cuts gaps to the day", async () => {
    const { report } = await check({
      manifest: entriesOf("INDEX", (entry) => {
        if (!entry.stats) return
        // Began the day before.
        if (entry.hour === hourOfDay(0))
          entry.stats.gaps = [gap("old", T - HOUR, T + 10 * MINUTE, "restart")]
        if (entry.hour === hourOfDay(23))
          entry.stats.gaps = [gap("open", T + DAY - 20 * MINUTE, null, "quiet")]
      }),
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. INDEX: 2 gaps, 30 min (restart, quiet)."
    )
  })

  it("mentions Kalshi's weekly maintenance without calling the day incomplete", async () => {
    const { report } = await check({
      manifest: entriesOf(FAMILY, (entry) => {
        if (entry.hour === hourOfDay(8) && entry.stats)
          entry.stats.gaps = [
            gap("m", T + 8 * HOUR, T + 10 * HOUR, "maintenance"),
          ]
      }),
    })
    expect(report.complete).toBe(true)
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: complete. 72 files for 3 streams, two copies each. Expected: KXBTC15M: 2 h 0 min of Kalshi's weekly maintenance."
    )
  })

  it("counts the markets that only Kalshi knows, and those that only the recorder knows", async () => {
    const { report } = await check({
      rest: ({ markets }) => {
        const list = markets.get(FAMILY) ?? []
        list.push({
          ticker: `${FAMILY}-27JAN050615-15`,
          openTs: T + 6 * HOUR,
          closeTs: T + 6 * HOUR + 15 * MINUTE,
          trades: [],
        })
        // Kalshi no longer lists the market of noon.
        list.splice(1, 1)
      },
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. KXBTC15M: 1 market never recorded; 1 market recorded that Kalshi does not list."
    )
    expect(report.findings.map(({ details }) => details)).toEqual([
      [`${FAMILY}-27JAN050615-15`],
      [MARKETS[1]?.ticker],
    ])
  })

  describe("a ladder's contract of a day, recorded in its last hour", () => {
    const LADDER = "KXETHD"
    const DAILY = `${LADDER}-DAY`
    const LAST_HOUR = T + 21 * HOUR
    /** Traded all day, once while the recorder began to follow it, and twice in its last hour. */
    const daily: FakeMarket = {
      ticker: DAILY,
      openTs: T - 3 * HOUR,
      closeTs: LAST_HOUR + HOUR,
      result: "yes",
      trades: [
        { ts: T + 5 * HOUR, qty: 900 },
        { ts: LAST_HOUR - 90_000, qty: 40 },
        { ts: LAST_HOUR + 10 * MINUTE, qty: 300 },
        { ts: LAST_HOUR + 50 * MINUTE, qty: 200 },
      ],
    }
    const checked = (
      stats: Partial<HourStats>,
      market: FakeMarket = daily
    ): Promise<Checked> =>
      check({
        manifest: (manifest, day) => {
          withFamily(LADDER)(manifest)
          const last = manifest.files.find(
            ({ stream, hour }) => stream === LADDER && hour === `${DAY_NAME}T21`
          )
          if (day === DAY_NAME && last?.stats) Object.assign(last.stats, stats)
        },
        options: { families: [FAMILY, LADDER] },
        rest: ({ markets }) => markets.set(LADDER, [structuredClone(market)]),
      })

    it.each<[string, [count: number, qty: number]]>([
      ["from the last hour on", [2, 500]],
      ["from two minutes before it on", [3, 540]],
    ])("is complete with the trades %s", async (_, trades) => {
      const { report, rest, file } = await checked({
        markets: [DAILY],
        trades: { [DAILY]: { [DAY_NAME]: trades } },
        results: { [DAILY]: "yes" },
      })
      expect(report.findings).toEqual([])
      // The minute prices of what was recorded, and no list of trades.
      expect(rest.calls.slice(rest.calls.indexOf(`list ${LADDER}`))).toEqual([
        `list ${LADDER}`,
        "candles 1 2027-01-05T20:58:00.000Z",
      ])
      const { candles } = JSON.parse(
        file(nightlyName(DAY_NAME, `${LADDER}.candles.ndjson.gz`))
      ) as { candles: { qty: number }[] }
      expect(candles.map(({ qty }) => qty)).toEqual([40, 300, 200])
    })

    it("is missing when that hour was not recorded", async () => {
      const { report } = await checked({})
      expect(report.findings).toMatchObject([
        {
          stream: LADDER,
          text: "1 market never recorded",
          details: [DAILY],
        },
        {
          stream: LADDER,
          text: "trades differ in 1 market (2 trades fewer recorded than Kalshi lists)",
        },
      ])
    })

    it.each<[string, [count: number, qty: number], string]>([
      ["fewer", [1, 200], "1 trade fewer recorded than Kalshi lists"],
      ["more", [5, 900], "2 trades more recorded than Kalshi lists"],
    ])("says when %s trades were recorded", async (_, trades, text) => {
      const { report, rest } = await checked({
        markets: [DAILY],
        trades: { [DAILY]: { [DAY_NAME]: trades } },
      })
      expect(report.findings).toMatchObject([
        { stream: LADDER, text: `trades differ in 1 market (${text})` },
      ])
      expect(rest.calls).toContain(`trades ${DAILY}`)
    })

    it("compares its result with the official one", async () => {
      const { report } = await checked({
        markets: [DAILY],
        trades: { [DAILY]: { [DAY_NAME]: [2, 500] } },
        results: { [DAILY]: "no" },
      })
      expect(report.findings).toMatchObject([
        { stream: LADDER, kind: "results", details: [DAILY] },
      ])
    })

    it("is not expected on a day that ends before its last hour begins", async () => {
      const later = { ...daily, closeTs: T + DAY + 2 * HOUR }
      const { report } = await checked({}, later)
      expect(report.findings).toEqual([])
    })

    it("counts on both days when its last hour goes over midnight", async () => {
      const over: FakeMarket = {
        ...daily,
        closeTs: T + DAY + 30 * MINUTE,
        trades: [
          { ts: T + 5 * HOUR, qty: 900 },
          { ts: T + DAY - 10 * MINUTE, qty: 70 },
          { ts: T + DAY + 10 * MINUTE, qty: 30 },
        ],
      }
      const stats = {
        markets: [DAILY],
        trades: { [DAILY]: { [DAY_NAME]: [1, 70] as [number, number] } },
      }
      const { report } = await checked(stats, over)
      expect(report.findings).toEqual([])
      const missed = await checked({}, over)
      expect(missed.report.line).toContain("KXETHD: 1 market never recorded")
    })
  })

  it("says so when Kalshi lists nothing under a family's name", async () => {
    const { report } = await check({
      rest: ({ markets }) => markets.set(FAMILY, []),
    })
    expect(report.line).toContain(
      "KXBTC15M: Kalshi lists no contracts of this family (check its name); 3 markets recorded that Kalshi does not list."
    )
  })

  it("calls it expected when a family had no market all day, as at a weekend", async () => {
    const GOLD = "KXGOLD15M"
    const rested = {
      manifest: withFamily(GOLD),
      options: { families: [FAMILY, GOLD] },
    }
    const window = (name: string, openTs: number): FakeMarket => ({
      ticker: `${GOLD}-${name}`,
      openTs,
      closeTs: openTs + 15 * MINUTE,
      trades: [],
    })
    // It opens again two days later, and Kalshi lists that already.
    const listed = await check({
      ...rested,
      rest: ({ markets }) => markets.set(GOLD, [window("NEXT", T + 3 * DAY)]),
    })
    // Kalshi lists nothing yet, but the family traded a few days ago.
    const before = await check({
      ...rested,
      rest: ({ markets }) => markets.set(GOLD, [window("LAST", T - 3 * DAY)]),
    })
    for (const { report } of [listed, before]) {
      expect(report.line).toBe(
        "ktrader recorder 2027-01-05: complete. 96 files for 4 streams, two copies each. Expected: no market all day in KXGOLD15M."
      )
      expect(report.findings).toEqual([])
    }
    // No market for more than a week: a name that Kalshi does not know, or no longer uses.
    const gone = await check({
      ...rested,
      rest: ({ markets }) => markets.set(GOLD, [window("OLD", T - 9 * DAY)]),
    })
    expect(gone.report.line).toBe(
      "ktrader recorder 2027-01-05: missing. KXGOLD15M: Kalshi lists no contracts of this family (check its name)."
    )
  })

  it("names every family that rested, in the line and in the report", async () => {
    const resting = [...FAMILIES, ...MORE_FAMILIES].filter(rests)
    const { report, file } = await check({
      manifest: (manifest) => {
        for (const family of resting) withFamily(family)(manifest)
      },
      options: { families: [FAMILY, ...resting] },
      rest: ({ markets }) => {
        for (const family of resting)
          markets.set(family, [
            {
              ticker: `${family}-NEXT`,
              openTs: T + DAY,
              closeTs: T + DAY + HOUR,
              trades: [],
            },
          ])
      },
    })
    expect(resting).toHaveLength(21)
    const saved = JSON.parse(
      file(nightlyName(DAY_NAME, "report.json"))
    ) as NightlyReport
    for (const text of [report.line, saved.notes.join()])
      expect(resting.filter((family) => !text.includes(family))).toEqual([])
    expect(report.complete).toBe(true)
  })

  it("does not call it a rest when a family on a coin had no market", async () => {
    const { report } = await check({
      rest: ({ markets }) =>
        markets.set(FAMILY, [
          {
            ticker: `${FAMILY}-BEFORE`,
            openTs: T - HOUR,
            closeTs: T - 45 * MINUTE,
            trades: [],
          },
        ]),
    })
    expect(report.line).toContain(
      "KXBTC15M: Kalshi lists no contracts of this family (check its name)"
    )
    expect(report.notes).toEqual([])
  })

  it("still counts a market that was missed on a day on which the family traded", async () => {
    const GOLD = "KXGOLD15M"
    const { report } = await check({
      manifest: withFamily(GOLD),
      options: { families: [FAMILY, GOLD] },
      rest: ({ markets }) =>
        markets.set(GOLD, [
          {
            ticker: `${GOLD}-A`,
            openTs: T + HOUR,
            closeTs: T + HOUR + 15 * MINUTE,
            trades: [],
          },
        ]),
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. KXGOLD15M: 1 market never recorded."
    )
  })

  it("asks in a ladder for the prices of what was traded, once for all contracts of the same hour", async () => {
    const LADDER = "KXETHD"
    const rung = (name: string, change: Partial<FakeMarket>): FakeMarket => ({
      ticker: `${LADDER}-${name}`,
      openTs: T + 5 * HOUR,
      closeTs: T + 6 * HOUR,
      trades: [],
      ...change,
    })
    const { report, rest } = await check({
      manifest: (manifest, day) => {
        withFamily(LADDER, {
          markets:
            day === DAY_NAME
              ? ["T1", "T2", "T3"].map((name) => `${LADDER}-${name}`)
              : [],
          trades: {},
        })(manifest)
        const first = manifest.files.find(({ stream }) => stream === LADDER)
        if (day === DAY_NAME && first?.stats)
          first.stats.trades = {
            [`${LADDER}-T1`]: { [DAY_NAME]: [1, 300] },
            [`${LADDER}-T3`]: { [DAY_NAME]: [1, 100] },
          }
      },
      options: { families: [FAMILY, LADDER] },
      rest: ({ markets }) =>
        markets.set(LADDER, [
          rung("T1", { trades: [{ ts: T + 5 * HOUR + MINUTE, qty: 300 }] }),
          rung("T2", {}),
          rung("T3", { trades: [{ ts: T + 5 * HOUR + MINUTE, qty: 100 }] }),
        ]),
    })
    expect(report.findings).toEqual([])
    expect(rest.calls.slice(rest.calls.indexOf(`list ${LADDER}`))).toEqual([
      `list ${LADDER}`,
      "candles 2 2027-01-05T04:00:00.000Z",
    ])
  })

  it("fetches the trades of a market whose volume differs, saves them and counts the difference", async () => {
    const { report, rest, saved, file } = await check({
      rest: ({ markets }) => {
        markets
          .get(FAMILY)?.[1]
          ?.trades.push(
            { ts: T + 12 * HOUR + 6 * MINUTE, qty: 100 },
            { ts: T + 12 * HOUR + 7 * MINUTE, qty: 100 }
          )
      },
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. KXBTC15M: trades differ in 1 market (2 trades fewer recorded than Kalshi lists)."
    )
    expect(rest.calls.filter((call) => call.startsWith("trades"))).toEqual([
      `trades ${MARKETS[1]?.ticker}`,
    ])
    const name = nightlyName(DAY_NAME, "KXBTC15M.trades.ndjson.gz")
    expect(saved).toContain(name)
    const kept = JSON.parse(file(name)) as { ticker: string; trades: object[] }
    expect(kept.ticker).toBe(MARKETS[1]?.ticker)
    expect(kept.trades).toHaveLength(3)
  })

  it("says when more was recorded than Kalshi lists", async () => {
    const { report } = await check({
      rest: ({ markets }) => {
        markets.get(FAMILY)?.[0]?.trades.pop()
      },
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. KXBTC15M: trades differ in 1 market (1 trade more recorded than Kalshi lists)."
    )
  })

  it("counts a trade by the day Kalshi stamped, though it arrived in the next day's file", async () => {
    // Without the next day's first file the last trade of the day is missing.
    const { report } = await check({
      manifest: (manifest, day) => {
        if (day === NEXT_DAY) manifest.files = []
      },
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. KXBTC15M: trades differ in 1 market (1 trade fewer recorded than Kalshi lists)."
    )
  })

  it("checks only so many markets trade by trade, and says how many it left", async () => {
    const { report, rest } = await check({
      options: { maxTradeChecks: 1 },
      rest: ({ markets }) => {
        markets.get(FAMILY)?.[0]?.trades.push({ ts: T + 62_000, qty: 100 })
        markets
          .get(FAMILY)?.[1]
          ?.trades.push({ ts: T + 12 * HOUR + 6 * MINUTE, qty: 900 })
      },
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. KXBTC15M: trades differ in 1 market (1 trade fewer recorded than Kalshi lists); volume differs in 1 more market that were not checked trade by trade."
    )
    // The biggest difference first.
    expect(rest.calls.at(-1)).toBe(`trades ${MARKETS[1]?.ticker}`)
  })

  it("compares the recorded results with the official ones", async () => {
    const { report } = await check({
      rest: ({ markets }) => {
        const [first] = markets.get(FAMILY) ?? []
        if (first) first.result = "no"
      },
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. KXBTC15M: 1 recorded result differ from the official one."
    )
  })

  it("says how much of the official index is there", async () => {
    const { report } = await check({
      options: { coins: ["BTC", "ETH"] },
      manifest: entriesOf("INDEX", (entry) => {
        if (entry.hour === hourOfDay(9) && entry.stats)
          entry.stats.indexSeconds.BTC = 3_000
      }),
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. INDEX: no official index for ETH; BTC has 99.3% of the day's seconds."
    )
    // A few seconds may be missing without a word.
    const nearly = await check({
      manifest: entriesOf("INDEX", (entry) => {
        if (entry.hour === hourOfDay(9) && entry.stats)
          entry.stats.indexSeconds.BTC = 3_575
      }),
    })
    expect(nearly.report.complete).toBe(true)
  })

  describe("the index of a coin that Kalshi may not send", () => {
    /** Open all day, said again at the top of every hour. */
    const never = (coin: string): GapStat =>
      gap(`never-${coin}`, T - HOUR, null, "restart", coin)

    it("is expected to be missing, and the day is complete", async () => {
      const { report } = await check({
        options: { coins: ["BTC", "HYPE", "NEAR"] },
        manifest: entriesOf("INDEX", (entry) => {
          if (entry.stats) entry.stats.gaps = [never("HYPE"), never("NEAR")]
        }),
      })
      expect(report.line).toBe(
        "ktrader recorder 2027-01-05: complete. 72 files for 3 streams, two copies each. Expected: INDEX: no official index for HYPE and NEAR."
      )
      expect(report).toMatchObject({ complete: true, findings: [] })
    })

    it("hides no gap of the others", async () => {
      const { report } = await check({
        options: { coins: ["BTC", "NEAR"] },
        manifest: entriesOf("INDEX", (entry) => {
          if (!entry.stats) return
          entry.stats.gaps = [never("NEAR")]
          if (entry.hour === hourOfDay(9))
            entry.stats.gaps.push(
              gap("b", T + 9 * HOUR, T + 9 * HOUR + 10 * MINUTE, "quiet", "BTC")
            )
        }),
      })
      expect(report.line).toBe(
        "ktrader recorder 2027-01-05: missing. INDEX: 1 gap, 10 min (quiet). Expected: INDEX: no official index for NEAR."
      )
    })

    it("is missing when it came for a part of the day only", async () => {
      const { report } = await check({
        options: { coins: ["BTC", "NEAR"] },
        manifest: entriesOf("INDEX", (entry) => {
          if (entry.stats && entry.hour === hourOfDay(9))
            entry.stats.indexSeconds.NEAR = 3_600
        }),
      })
      expect(report.line).toBe(
        "ktrader recorder 2027-01-05: missing. INDEX: NEAR has 4.1% of the day's seconds."
      )
    })
  })

  it("keeps in the report every index that the line has no room for", async () => {
    const { report } = await check({
      options: { coins: INDEX_COINS },
      manifest: entriesOf("INDEX", ({ stats, hour }) => {
        if (stats)
          stats.indexSeconds =
            hour === hourOfDay(9)
              ? Object.fromEntries(INDEX_COINS.map((coin) => [coin, 3_600]))
              : {}
      }),
    })
    expect(report.findings).toEqual([
      expect.objectContaining({
        text: "BTC has 4.1%, ETH has 4.1%, SOL has 4.1% and 6 more of the day's seconds",
        details: INDEX_COINS.map((coin) => `${coin} has 4.1%`),
      }),
    ])
  })

  it("says which exchange sent no prices, and which was quiet for long", async () => {
    const { report } = await check({
      options: { spot: [...KEYS, "kraken:ETH"] },
      manifest: entriesOf("SPOT", (entry) => {
        const spot = entry.stats?.spot["bitstamp:BTC"]
        if (entry.hour === hourOfDay(2) && spot)
          spot.longestQuietMs = 14 * MINUTE
      }),
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. SPOT: no prices from kraken ETH; bitstamp BTC was quiet for 14 min."
    )
  })

  it("keeps in the report every exchange that the line has no room for", async () => {
    const more = ["ETH", "SOL", "XRP"].flatMap((coin) => [
      `kraken:${coin}`,
      `bitstamp:${coin}`,
    ])
    const { report } = await check({ options: { spot: [...KEYS, ...more] } })
    expect(report.line).toContain(
      "SPOT: no prices from kraken ETH, bitstamp ETH, kraken SOL and 3 more."
    )
    expect(report.findings.map(({ details }) => details)).toEqual([
      more.map((key) => key.replace(":", " ")),
    ])
  })

  it("counts an hour without a single price as quiet from start to end", async () => {
    const { report } = await check({
      manifest: entriesOf("SPOT", (entry) => {
        if (entry.hour === hourOfDay(2) && entry.stats)
          delete entry.stats.spot["kraken:BTC"]
      }),
    })
    expect(report.line).toContain("SPOT: kraken BTC was quiet for 60 min.")
  })

  it("says how many files are not yet in each store", async () => {
    const { report } = await check({
      manifest: (manifest, day) => {
        if (day !== DAY_NAME) return
        for (const entry of manifest.files.slice(0, 5))
          entry.copies.second = false
        const [first] = manifest.files
        if (first) first.copies.primary = false
      },
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. COPIES: 1 file not yet in the primary store; 5 files not yet in the second copy."
    )
  })

  it("says so when Kalshi could not be asked, and still checks everything else", async () => {
    const { report, logs, dir } = await check({
      rest: ({ failing }) => failing.add("candles"),
      manifest: entriesOf("SPOT", (entry) => {
        if (entry.hour === hourOfDay(7) && entry.stats)
          entry.stats.ended = false
      }),
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. KXBTC15M: Kalshi could not be asked, so its trades and markets are unchecked. SPOT: hour 07 stops short."
    )
    expect(logs).toEqual([
      "warn: The nightly check could not read KXBTC15M from Kalshi: Kalshi answered 503 to candles.",
    ])
    expect(existsSync(join(dir, nightlyName(DAY_NAME, "report.json")))).toBe(
      true
    )
  })

  it("stops at once when the recorder is shutting down", async () => {
    const stopping = new AbortController()
    stopping.abort(new Error("stopping"))
    await expect(
      check({
        options: { signal: stopping.signal },
        rest: ({ failing }) => failing.add("list"),
      })
    ).rejects.toThrow("stopping")
  })
})

describe("the line itself", () => {
  it("never holds a ticker, a price or more than one line, whatever is missing", async () => {
    const { report } = await check({
      rest: ({ markets }) => {
        const list = markets.get(FAMILY) ?? []
        list[0]?.trades.pop()
        if (list[1]) list[1].result = "yes"
        list.push({
          ticker: `${FAMILY}-27JAN050615-15`,
          openTs: T + 6 * HOUR,
          closeTs: T + 6 * HOUR + 15 * MINUTE,
          trades: [],
        })
        list.splice(2, 1)
      },
      manifest: (manifest, day) => {
        if (day !== DAY_NAME) return
        manifest.files = manifest.files.filter(
          ({ stream, hour }) => stream !== "SPOT" || hour !== hourOfDay(3)
        )
        for (const entry of manifest.files) {
          if (entry.stats && entry.hour === hourOfDay(5))
            entry.stats.gaps = [gap("a", T + 5 * HOUR, T + 5 * HOUR + 9_000)]
          entry.copies.second = false
        }
      },
    })
    expect(report.findings.length).toBeGreaterThan(8)
    expect(unsafeIn(report.line, [])).toBeNull()
    for (const { ticker } of MARKETS) expect(report.line).not.toContain(ticker)
    // The tickers are in the report, which stays in private storage.
    expect(JSON.stringify(report.findings)).toContain(MARKETS[1]?.ticker)
  })

  it("is cut when it gets too long for a phone, and says where the rest is", async () => {
    const families = Array.from({ length: 40 }, (_, i) => `KXFAMILY${i}`)
    const { report } = await check({ options: { families } })
    expect(report.line.length).toBeLessThan(1_000)
    expect(report.line).toMatch(
      / … and more: see the report next to the day's files\.$/
    )
    expect(report.findings.length).toBeGreaterThanOrEqual(80)
  })
})

describe("the line for all families that the recorder can have", () => {
  const ALL: string[] = [...FAMILIES, ...MORE_FAMILIES]
  /** A day on which every family has a file for each hour, and one market that lies in it and in Kalshi's list. */
  const dayOf = (change: (manifest: Manifest) => void) =>
    check({
      options: { families: ALL, coins: ["BTC", "ETH"] },
      manifest: (manifest, day) => {
        if (day !== DAY_NAME) return
        for (const family of ALL)
          if (family !== FAMILY)
            withFamily(family, { markets: [`${family}-A`] })(manifest)
        for (const entry of manifest.files)
          if (entry.stats && entry.stream === "INDEX")
            entry.stats.indexSeconds.ETH = 3_600
        change(manifest)
      },
      rest: ({ markets }) => {
        for (const family of ALL)
          if (family !== FAMILY)
            markets.set(family, [
              {
                ticker: `${family}-A`,
                openTs: T + HOUR,
                closeTs: T + 2 * HOUR,
                trades: [],
              },
            ])
      },
    })
  /** A gap in every stream, longer from family to family, as their lists are read one after another. */
  const gapEverywhere =
    (cause: GapStat["cause"], ms = 12_000) =>
    (manifest: Manifest): void => {
      for (const { stream = "", hour, stats } of manifest.files) {
        const place = Math.max(0, ALL.indexOf(stream))
        if (stats && hour === hourOfDay(9))
          stats.gaps = [
            gap("r", T + 9 * HOUR, T + 9 * HOUR + ms + place * 1_000, cause),
          ]
      }
    }

  it("still says what is missing of the index, the prices and the copies after a restart", async () => {
    const { report } = await dayOf((manifest) => {
      gapEverywhere("restart")(manifest)
      for (const { stream, stats, copies } of manifest.files) {
        if (stream === "INDEX") delete stats?.indexSeconds.BTC
        if (stream === "SPOT") delete stats?.spot["kraken:BTC"]
        if (stream === "SPOT") copies.second = false
      }
    })
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: missing. all 35 families: 1 gap, up to 46 s (restart). INDEX: 1 gap, 12 s (restart); no official index for BTC. SPOT: 1 gap, 12 s (restart); no prices from kraken BTC. COPIES: 24 files not yet in the second copy. … and more: see the report next to the day's files."
    )
    // The report has every family with its own length.
    expect(
      report.findings
        .filter(({ kind, stream }) => kind === "gaps" && ALL.includes(stream))
        .map(({ stream, text }) => [stream, text])
    ).toEqual(ALL.map((name, i) => [name, `1 gap, ${12 + i} s (restart)`]))
  })

  it("says once that every stream had Kalshi's weekly maintenance", async () => {
    const { report } = await dayOf(gapEverywhere("maintenance", 2 * HOUR))
    expect(report.line).toBe(
      "ktrader recorder 2027-01-05: complete. 888 files for 37 streams, two copies each. Expected: all 35 families: up to 2 h 1 min of Kalshi's weekly maintenance; INDEX: 2 h 0 min of Kalshi's weekly maintenance; SPOT: 2 h 0 min of Kalshi's weekly maintenance. … and more: see the report next to the day's files."
    )
    expect(report.notes).toHaveLength(37)
  })

  it("leaves out the last families when they have too many different faults, and nothing else", async () => {
    const { report } = await dayOf((manifest) => {
      for (const { stream = "", hour, stats } of manifest.files) {
        const place = ALL.indexOf(stream)
        if (stats && hour === hourOfDay(9) && place >= 0)
          stats.gaps = Array.from({ length: place + 1 }, (_, i) =>
            gap(
              `r${i}`,
              T + 9 * HOUR + i * MINUTE,
              T + 9 * HOUR + i * MINUTE + 1_000
            )
          )
        if (stream === "INDEX") delete stats?.indexSeconds.BTC
        if (stream === "SPOT" && hour === hourOfDay(3) && stats)
          stats.ended = false
      }
    })
    expect(report.line.length).toBeLessThan(1_000)
    expect(report.line).toContain("KXBTC15M: 1 gap, 1 s (lost connection).")
    expect(report.line).not.toContain("KXINXU")
    expect(report.line).toMatch(
      /\. INDEX: no official index for BTC\. SPOT: hour 03 stops short\. … and more: see the report next to the day's files\.$/
    )
    expect(report.findings).toHaveLength(37)
  })
})

describe("writing a length of time", () => {
  it.each([
    [0, "0 s"],
    [95_000, "95 s"],
    [119_400, "119 s"],
    [14 * MINUTE, "14 min"],
    [119 * MINUTE, "119 min"],
    [2 * HOUR + 3 * MINUTE, "2 h 3 min"],
  ])("%d ms is %s", (ms, text) => {
    expect(span(ms)).toBe(text)
  })
})

describe("other gaps around Kalshi's weekly maintenance", () => {
  // 7 January 2027 is a Thursday. The maintenance is from 08:00 to 10:00 UTC,
  // with five minutes on each side.
  const thursday = dayStart("2027-01-07")
  const at = (hour: number, minute = 0): number =>
    thursday + hour * HOUR + minute * MINUTE
  const stats = hourCounter("2027-01-07T08").done()
  const found = (...gaps: GapStat[]) => {
    const { finding, note } = gapFindings(
      FAMILY,
      [{ hour: "2027-01-07T08", stats: { ...stats, gaps } }],
      thursday,
      thursday + DAY
    )
    return {
      lost: finding?.text ?? null,
      note: note && `${note.stream}: ${note.text}`,
    }
  }
  const NOTE = "KXBTC15M: 2 h 0 min of Kalshi's weekly maintenance"

  it("counts nothing as lost while the maintenance lasts", () => {
    expect(
      found(
        gap("m", at(8), at(10), "maintenance"),
        gap("a", at(8, 1), at(10)),
        gap("b", at(9), at(9), "sequence gap", "X")
      )
    ).toEqual({ lost: null, note: NOTE })
  })

  it("counts what was lost before and after it", () => {
    expect(
      found(
        gap("a", at(7, 53), at(10, 8)),
        gap("m", at(7, 55), at(10, 8), "maintenance")
      ).lost
    ).toBe("2 gaps, 5 min (lost connection)")
  })

  it("counts hours without data after Kalshi came back, also while the first gap is still open", () => {
    expect(
      found(gap("m", at(8), at(14), "maintenance"), gap("a", at(10, 6), at(14)))
        .lost
    ).toBe("1 gap, 3 h 54 min (lost connection)")
  })

  it("counts the hours after the maintenance when its own gap is the only one", () => {
    // The connection was never open again, so nothing broke that could have a gap of its own.
    expect(found(gap("m", at(8), at(14), "maintenance"))).toEqual({
      lost: "1 gap, 3 h 55 min (after maintenance)",
      note: "KXBTC15M: 2 h 5 min of Kalshi's weekly maintenance",
    })
    // A few minutes to connect again are part of it.
    expect(found(gap("m", at(8), at(10, 8), "maintenance")).lost).toBeNull()
  })

  it("counts a maintenance gap that lasts into the next day there too", () => {
    const friday = thursday + DAY
    const { finding, note } = gapFindings(
      FAMILY,
      [
        {
          hour: "2027-01-08T00",
          stats: {
            ...stats,
            gaps: [gap("m", at(8), friday + 30 * MINUTE, "maintenance")],
          },
        },
      ],
      friday,
      friday + DAY
    )
    expect(finding?.text).toBe("1 gap, 30 min (after maintenance)")
    expect(note).toBeNull()
  })

  it("lets the maintenance of one part excuse nothing in the rest", () => {
    expect(
      found(
        gap("m", at(8), at(9), "maintenance", "news"),
        gap("a", at(8), at(8, 4))
      ).lost
    ).toBe("1 gap, 4 min (lost connection)")
  })
})

describe("gaps that several files know", () => {
  const day = dayStart("2027-01-05")
  const entry = (hour: string, ...gaps: GapStat[]) => ({
    hour: `2027-01-05T${hour}`,
    stats: { ...hourCounter(`2027-01-05T${hour}`).done(), gaps },
  })
  const lost = (...entries: ReturnType<typeof entry>[]) =>
    gapFindings(FAMILY, entries, day, day + DAY).finding?.text

  it("counts one that goes on over the hours once", () => {
    const from = day + 5 * HOUR + 50 * MINUTE
    expect(
      lost(
        entry("05", gap("a", from, null)),
        entry("06", gap("a", from, from + 20 * MINUTE))
      )
    ).toBe("1 gap, 20 min (lost connection)")
  })

  it("keeps two apart that began without a known time and so have the same name", () => {
    // Every file without a file before it begins with a gap of this name.
    const first = (hour: number): GapStat => ({
      id: "restart-first",
      seenTs: day + hour * HOUR,
      cause: "restart",
      fromTs: null,
      toTs: day + hour * HOUR + MINUTE,
    })
    expect(
      lost(entry("00", first(0)), entry("06", first(6)), entry("15", first(15)))
    ).toBe("3 gaps, 3 min (restart)")
  })
})
