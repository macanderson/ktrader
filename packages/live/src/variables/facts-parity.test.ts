/**
 * The proof of `parity.test.ts` for what is said of a contract itself and for its minute bars:
 *
 *   the bot:  messages -> KalshiSocket with a facts feed -> onMarketEvent -> createSeconds
 *   the lab:  messages -> rows of `life` -> createLakeReader -> createSeconds
 *
 * and the candles beside both. The bot has no feed of minutes yet, so the test hands them to it.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"

import type { MarketEvent } from "@ktrader/core/variables/events"
import { DAY_MS } from "@ktrader/core/variables/past"
import { createRegistry } from "@ktrader/core/variables/registry"
import {
  ALL_SETTINGS,
  inOrder,
  madeUpMarket,
} from "@ktrader/core/variables/testing"
import { createFactsFeed } from "@ktrader/kalshi/facts-feed"
import { closeOf } from "@ktrader/kalshi/tickers"
import { beforeAll, describe, expect, it } from "vitest"

import { arrivedNs, createLakeReader, parseLakeRow } from "./lake-events"
import type { LakeRow } from "./lake-events"
import { playToBot, sorted, tableOfBot } from "./testing/made-up-bot"
import { linesOf, rowsOf, tapeOf } from "./made-up-hour"
import type { Holes, News, Step } from "./made-up-hour"
import {
  candleRowsOf,
  candlesOf,
  ended,
  feesSaid,
  listed,
  minuteHeard,
  strikeSaid,
  walkOf,
} from "./made-up-news"
import type { MadeUpCandle } from "./made-up-news"
import { fillSecondTable, rawColumn } from "./second-table"
import type { TableRow } from "./second-table"

const MINUTE = 60_000
const SERIES = "KXETH15M"
/** Made up, and named like a real series, or the feed of facts would not follow it. */
const [BEFORE, OWN, NEXT] = [
  `${SERIES}-30JAN021200-00`,
  `${SERIES}-30JAN021215-15`,
  `${SERIES}-30JAN021230-30`,
] as const
const INDEX = "ETHUSD_RTI"
const CLOSE = closeOf(OWN) ?? 0
const OPEN = CLOSE - 15 * MINUTE
const MIDNIGHT = OPEN - (OPEN % DAY_MS)
/** When a bar counts as known. Written out, so that a change of it has to be made here as well. */
const KNOWN_AFTER = 10_000

const registry = createRegistry({
  ...ALL_SETTINGS,
  ageSeconds: { ...ALL_SETTINGS.ageSeconds, minutes: 10 },
})

const inTime = (rows: readonly LakeRow[]): LakeRow[] =>
  rows.toSorted((a, b) =>
    BigInt(arrivedNs(a)) < BigInt(arrivedNs(b)) ? -1 : 1
  )

async function fill(
  rows: readonly LakeRow[],
  startTs?: number,
  by = registry
): Promise<TableRow[]> {
  const table: TableRow[] = []
  await fillSecondTable(inTime(rows), {
    ...{ registry: by, from: MIDNIGHT, until: MIDNIGHT + DAY_MS, startTs },
    tallies: [],
    write: (row) => void table.push(row),
  })
  return table
}

function botOf(
  steps: readonly Step[],
  candles: readonly MadeUpCandle[],
  after = KNOWN_AFTER
): TableRow[] {
  const { heard } = playToBot(steps, {
    ...{ follow: [BEFORE, OWN, NEXT], series: SERIES, index: INDEX },
    factsFeed: createFactsFeed(),
  })
  const all = [...heard, ...candles.map((one) => minuteHeard(one, after))]
  return tableOfBot(inOrder(all), [], MIDNIGHT + DAY_MS, { registry }).rows
}

/** What the column said last of the market by then. */
const at = (rows: readonly TableRow[], ts: number, column: string, of = OWN) =>
  rows.findLast((row) => row.ticker === of && Number(row.ts_ms) <= ts)?.[column]

describe("a contract's life and its minutes through the bot and through the lab", () => {
  const from = OPEN - MINUTE
  const news: News[] = [
    listed(BEFORE, from + 1_000),
    listed(OWN, from + 1_200),
    listed(NEXT, from + 1_400),
    strikeSaid(OWN, 50_010, OPEN + 1_000),
    // The same message twice, and one that took a long way and holds the number from before.
    strikeSaid(OWN, 50_010, OPEN + 1_100, OPEN + 995),
    strikeSaid(OWN, 49_000, OPEN + 9_000, OPEN + 500),
    ended(BEFORE, "yes", OPEN + 20_000),
    feesSaid(OWN, 0.5, OPEN + 2 * MINUTE),
    // This one is lost, and the next one shows it.
    strikeSaid(NEXT, 50_500, OPEN + 4 * MINUTE),
    listed(OWN, OPEN + 5 * MINUTE),
    strikeSaid(OWN, 50_020, OPEN + 5 * MINUTE + 3_000),
    // An event with fees of its own has none until they are said again.
    feesSaid(OWN, 0.5, OPEN + 5 * MINUTE + 4_000),
    // And after the line was down.
    listed(OWN, OPEN + 11 * MINUTE),
    strikeSaid(OWN, 50_030, OPEN + 11 * MINUTE + 3_000),
    feesSaid(OWN, 1, OPEN + 11 * MINUTE + 4_000),
  ]
  const holes: Holes = {
    lost: [{ channel: "market_lifecycle_v2", at: OPEN + 4 * MINUTE }],
    down: [OPEN + 9 * MINUTE, OPEN + 9 * MINUTE + 3_000],
  }
  /** Kalshi sends the book of every market that is followed, also of one that nobody trades. */
  const quiet = [BEFORE, NEXT].map((ticker): MarketEvent => ({
    ...{ type: "book", ticker, ts: from, seenTs: from },
    ...{ bids: [[4_000, 500]], asks: [[6_000, 500]] },
  }))
  const market = madeUpMarket({
    ...{ seed: 5, from, seconds: 16 * 60 + 5, ticker: OWN, index: INDEX },
  })
  const steps = linesOf(
    [...quiet, ...market, ...news].toSorted((a, b) => a.seenTs - b.seenTs),
    from,
    holes
  )
  const candles = candlesOf(OWN, OPEN, 15)
  let table: TableRow[]
  let bot: TableRow[]

  beforeAll(async () => {
    table = await fill([...rowsOf(steps), ...candleRowsOf(candles)])
    bot = botOf(steps, candles)
  }, 120_000)

  it("give the same rows to the digit", () => {
    const [ours, theirs] = [sorted(bot), sorted(table)]
    const first = ours.findIndex((row, i) => row !== theirs[i])
    expect(ours[first]).toEqual(theirs[first])
    expect(ours).toHaveLength(theirs.length)
    expect(theirs.length).toBeGreaterThan(900)
  })

  it("fill every column of the facts and of the minutes that somebody can know", () => {
    const columns = registry.variables
      .filter(({ inputs }) => inputs.facts !== undefined || inputs.minutes)
      .map(({ name, version }) => `${name}_v${version}`)
    const empty = columns.filter(
      // Without tallies of the past the number itself is all that there is of some.
      (column) =>
        !table.some((row) => typeof row[rawColumn(column)] === "number")
    )
    expect(columns.length).toBeGreaterThan(40)
    expect(empty).toEqual(NEVER_SAID)
  })
  const NEVER_SAID = [
    // A contract of this kind has no upper edge, and no message says when its series began.
    ...["cap_strike_v1", "series_age_v1"],
    // It looks at the index from a whole window before the open on, and these rows begin a minute before it.
    "index_move_window_before_v1",
  ]

  it("know nothing of a contract after a hole until it is said again", () => {
    const fee = "taker_fee_yes_v1"
    const said = (ts: number) => typeof at(table, ts, fee)
    expect(said(OPEN + 3 * MINUTE)).toBe("number")
    // The message that shows the hole is the one that says it all again.
    expect(said(OPEN + 5 * MINUTE - 1_000)).toBe("number")
    expect(said(OPEN + 9 * MINUTE - 1_000)).toBe("number")
    expect(said(OPEN + 10 * MINUTE)).toBe("object")
    expect(said(OPEN + 12 * MINUTE)).toBe("number")
    // The prices of its minutes are of another line, which did not break.
    expect(at(table, OPEN + 10 * MINUTE + 30_000, "minute_ask_v1")).toEqual(
      expect.any(Number)
    )
  })

  // Much to work out: a busy machine needs longer than the usual five seconds.
  it("never show a bar before it could be known", async () => {
    // With an age of two seconds the arrival alone holds it back.
    const quick = await fill(
      [...rowsOf(steps), ...candleRowsOf(candles)],
      undefined,
      createRegistry(ALL_SETTINGS)
    )
    const ask = (ts: number) => at(quick, ts, "minute_ask_v1")
    for (const minute of [1, 2, 7]) {
      const end = OPEN + minute * MINUTE
      const own = Number(candles[minute - 1]?.msg.end_period_ts) * 1_000
      expect(own).toBe(end)
      // Two seconds after its end the bar before is no longer the newest minute, and nobody has this one.
      for (let ts = end + 2_000; ts < end + KNOWN_AFTER; ts += 1_000)
        expect([ts - end, ask(ts)]).toEqual([ts - end, null])
      expect(ask(end + KNOWN_AFTER)).toBe((44 + minute - 1 + 3) * 100)
    }
  }, 60_000)

  it("are the same for a bot that gets its bars sooner than the age that the registry states", () => {
    expect(sorted(botOf(steps, candles, 3_000))).toEqual(sorted(bot))
  })
})

describe("the rows of a contract that was listed long before", () => {
  const startTs = OPEN - MINUTE
  const early = [
    { at: startTs - 2 * DAY_MS, type: "connected" },
    { at: startTs - 2 * DAY_MS, type: "subscribed" },
  ] satisfies Step[]
  const message = ({ kind, msg, seenTs }: News, seq: number): Step => ({
    ...{ at: seenTs, type: "message", channel: "market_lifecycle_v2" },
    ...{ kind, seq, msg, sentTs: seenTs - 5 },
  })
  const before = [
    ...early,
    message(listed(BEFORE, startTs - 2 * DAY_MS + 1_000), 1),
    message(listed(OWN, startTs - DAY_MS), 2),
  ]
  const own = [
    message(strikeSaid(OWN, 50_010, OPEN + 1_000), 3),
    message(ended(BEFORE, "no", OPEN + 20_000), 4),
  ]
  const market = linesOf(
    madeUpMarket({
      ...{ seed: 6, from: startTs, seconds: 120, ticker: OWN, index: INDEX },
    }),
    startTs
  )
  const ofMarket = rowsOf(market)
  const ofLife = rowsOf([...before, ...own]).filter(({ src_key }) =>
    String(src_key).includes("stream=life")
  )

  it("give the seconds that a bot has which ran all along, and work out none from before", async () => {
    const all = [...ofLife, ...ofMarket]
    const read = createLakeReader()
    const heard = inTime(all).flatMap((row) => read(row))
    // Two days of seconds: what the option spares.
    const { rows } = tableOfBot(heard, [], MIDNIGHT + DAY_MS, { registry })
    const since = rows.filter(({ ts_ms }) => Number(ts_ms) > startTs)
    const table = await fill(all, startTs)
    expect(at(table, OPEN + 30_000, "edge_distance_v1")).toEqual(
      expect.any(Number)
    )
    // The first second says everything, and that bot had said a part of it before.
    const later = (some: readonly TableRow[]) =>
      sorted(some.filter(({ ts_ms }) => Number(ts_ms) > startTs + 1_000))
    expect(later(table)).toEqual(later(since))
    expect(later(table).length).toBeGreaterThan(100)
    expect(Math.min(...table.map(({ ts_ms }) => Number(ts_ms)))).toBe(startTs)
  }, 60_000)

  it("give no facts when the listing is left out", async () => {
    const late = ofLife.filter(({ recv_ns }) => String(recv_ns) > `${startTs}`)
    const table = await fill([...late, ...ofMarket], startTs)
    const filled = await fill([...ofLife, ...ofMarket], startTs)
    const column = "seconds_to_close_v1"
    expect(at(table, OPEN + 30_000, column) ?? null).toBeNull()
    expect(at(filled, OPEN + 30_000, column)).toEqual(expect.any(Number))
  })
})

/**
 * As in `parity.test.ts`: `lake/made-up-facts` holds the raw lines of a contract's life and of its first minutes, and
 * `apps/lake/sql/variables.test.mjs` turns them into `rows.txt` there, with the loader's SQL and with `life-rows.sql` and
 * `minute-rows.sql`. Both are made again when something here changes, with the two commands that stand there.
 */
describe("the rows of a contract's life and minutes as the lake writes them", () => {
  const made = join(import.meta.dirname, "lake", "made-up-facts")
  const from = OPEN - 50_000
  const steps = linesOf(
    [
      listed(BEFORE, from + 1_000),
      listed(OWN, from + 2_000),
      strikeSaid(OWN, 50_010.5, OPEN + 1_000),
      ended(BEFORE, "yes", OPEN + 20_000),
      // Lost, and the next one shows it.
      feesSaid(OWN, 1, OPEN + 30_000),
      listed(OWN, OPEN + 90_000),
      feesSaid(OWN, 0.5, OPEN + 91_000),
      // Said while the line is down, and after it.
      listed(NEXT, OPEN + 121_000),
      listed(OWN, OPEN + 140_000),
      listed("KXSOL15M-30JAN021215-15", OPEN + 141_000),
    ],
    from,
    {
      lost: [{ channel: "market_lifecycle_v2", at: OPEN + 30_000 }],
      down: [OPEN + 120_000, OPEN + 125_000],
    }
  )
  const candles = [
    ...candlesOf(OWN, OPEN, 3),
    ...candlesOf("KXSOL15M-30JAN021215-15", OPEN, 1),
  ]
  const raw = [
    ...[...tapeOf(steps)].filter(([name]) => name.includes("stream=life")),
    walkOf(candles),
  ]
  const rows = readFileSync(join(made, "rows.txt"), "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map(parseLakeRow)
  const eventsOf = (some: readonly LakeRow[]): MarketEvent[] => {
    const read = createLakeReader()
    return inTime(some).flatMap((row) => read(row))
  }

  it("come from these raw lines", async () => {
    for (const [name, text] of raw)
      await expect(text).toMatchFileSnapshot(join(made, name))
  })

  it("say what the test's own rows say", () => {
    const ours = rowsOf(steps).filter(
      ({ src_key, ticker }) =>
        String(src_key).includes("stream=life") &&
        !(typeof ticker === "string" && ticker.startsWith("KXSOL"))
    )
    const own = candles.filter(({ ticker }) => ticker === OWN)
    const events = eventsOf(rows)
    expect(events).toEqual(eventsOf([...ours, ...candleRowsOf(own)]))
    const count = (type: string) =>
      events.filter((event) => event.type === type).length
    expect(count("minute")).toBe(3)
    expect(count("gap")).toBe(2)
    expect(count("facts")).toBeGreaterThan(5)
  })
})
