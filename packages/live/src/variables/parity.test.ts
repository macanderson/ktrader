/**
 * The proof that a variable is the same number in the lab and in the bot: one made-up hour of
 * Kalshi's messages goes both ways, and every number of every second has to be equal.
 *
 *   the bot:  messages -> KalshiSocket -> onMarketEvent -> createSeconds
 *   the lab:  messages -> rows of the lake -> fillSecondTable
 */
import { generateKeyPairSync } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import type { MarketEvent } from "@ktrader/core/variables/events"
import { DAY_MS } from "@ktrader/core/variables/past"
import type { DayTally } from "@ktrader/core/variables/past"
import { createRegistry } from "@ktrader/core/variables/registry"
import { createSeconds } from "@ktrader/core/variables/seconds"
import type { SecondsOptions } from "@ktrader/core/variables/seconds"
import {
  inOrder,
  madeUpMarket,
  NOON,
  MORE_SETTINGS,
  TICKER,
} from "@ktrader/core/variables/testing"
import { closeOf } from "@ktrader/kalshi/tickers"
import { KalshiSocket } from "@ktrader/kalshi/socket"
import type { SocketEvent } from "@ktrader/kalshi/socket"
import { ScriptLine } from "@ktrader/kalshi/testing/script-line"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { beforeAll, describe, expect, it } from "vitest"

import { parseLakeRow } from "./lake-events"
import type { LakeRow } from "./lake-events"
import { linesOf, rowsOf, tapeOf } from "./made-up-hour"
import type { Holes, Step } from "./made-up-hour"
import { fillSecondTable, rawColumn, toTableRow } from "./second-table"
import type { SecondTableOptions, TableRow } from "./second-table"

const MINUTE = 60_000
const HOUR = 3_600
const MIDNIGHT = NOON - (NOON % DAY_MS)
const OTHER = "KXTEST15M-30JAN021230-30"
const registry = createRegistry(MORE_SETTINGS)

/** Two contracts of one series and the index. */
const hourFrom = (from: number, seconds: number, seed: number) =>
  inOrder([
    ...madeUpMarket({ seed, from, seconds }),
    ...madeUpMarket({
      seed: seed + 1,
      from,
      seconds,
      ticker: OTHER,
      index: null,
    }),
  ])

const HOLES: Holes = {
  askedAt: NOON + 10 * MINUTE,
  lost: [
    { channel: "orderbook_delta", at: NOON + 20 * MINUTE },
    { channel: "trade", at: NOON + 30 * MINUTE },
  ],
  down: [NOON + 40 * MINUTE, NOON + 40 * MINUTE + 3_000],
}

/** Plays the messages to the socket that a bot has, at the moments they came. */
function playToBot(
  steps: readonly Step[],
  { isHeard = true, follow = [TICKER, OTHER] } = {}
) {
  const clock = new StepClock((steps[0]?.at ?? NOON) - 1_000)
  const line = new ScriptLine()
  const heard: MarketEvent[] = []
  const events: SocketEvent[] = []
  const socket = new KalshiSocket({
    // Never used to sign anything: a scripted line needs no signature.
    credentials: {
      keyId: "script",
      privateKey: generateKeyPairSync("ed25519").privateKey,
    },
    url: "wss://script.test",
    now: clock.now,
    timers: clock.timers,
    random: () => 1,
    dial: line.dial,
    timing: { silenceMs: 1e9, retryMs: 10, longestRetryMs: 40 },
    index: "TESTI",
    series: ["KXTEST15M"],
    onEvent: (event) => events.push(event),
    ...(isHeard && { onMarketEvent: (event) => heard.push(event) }),
  })
  socket.follow({ books: follow, trades: follow })
  socket.start()
  const sids = new Map<string, number>()
  let answered = 0
  for (const step of steps) {
    clock.runUntil(step.at)
    switch (step.type) {
      case "connected":
        line.open()
        break
      case "disconnected":
        line.drop()
        break
      case "subscribed":
        for (const { id, cmd, params } of line.sent.slice(answered)) {
          if (cmd !== "subscribe") continue
          const [channel] = (params as { channels: string[] }).channels
          sids.set(channel ?? "", Number(id))
          line.hear({ id, type: "subscribed", msg: { channel, sid: id } })
        }
        answered = line.sent.length
        break
      case "message": {
        const { channel, kind, seq, msg, sentTs, isOwn } = step
        if (isOwn) break
        const sid = sids.get(channel)
        line.hear({ type: kind, sid, seq, msg, sending_ts_ms: sentTs })
        break
      }
    }
  }
  // Stopping is a gap, too, and the hour goes on after its last message.
  const told = { heard: [...heard], events: [...events] }
  socket.stop()
  return told
}

/** The table that a bot would write, with what it heard. Its tallies can come late, and it can name its columns. */
function tableOfBot(
  heard: readonly MarketEvent[],
  tallies: readonly DayTally[],
  until: number,
  {
    late = -Infinity,
    only,
  }: { late?: number } & Pick<SecondsOptions, "only"> = {}
) {
  let isThere = late === -Infinity
  const seconds = createSeconds({
    registry,
    closeOf,
    tallies: (asset) =>
      isThere ? tallies.filter((one) => one.asset === asset) : [],
    only,
    // As a bot does: it reads none of its own.
    makesTallies: false,
  })
  const rows = [
    ...heard.flatMap((event) => {
      if (isThere || event.seenTs < late) return seconds.hear(event)
      isThere = true
      return [...seconds.renewPast(late), ...seconds.hear(event)]
    }),
    ...seconds.advance(until + 1),
  ].map((row) => toTableRow(row, seconds.columns, registry.id))
  return {
    rows,
    columns: [...seconds.columns.market, ...seconds.columns.index],
  }
}

const sorted = (rows: readonly TableRow[]): string[] =>
  rows.map((row) => JSON.stringify([row.recv_ns, row.ticker, row])).sort()

describe("one hour through the bot and through the lab", () => {
  const steps = linesOf(hourFrom(NOON, HOUR, 31), NOON, HOLES)
  let saved: DayTally[]
  const table: TableRow[] = []
  let heard: MarketEvent[]
  let bot: TableRow[]
  let columns: string[]

  beforeAll(async () => {
    // The two days before, filled by the same job.
    const before = [2, 1].flatMap((days) => {
      const from = NOON - days * DAY_MS
      return rowsOf(linesOf(hourFrom(from, 600, 10 * days), from))
    })
    const past = await fillSecondTable(before, {
      registry,
      from: MIDNIGHT - 2 * DAY_MS,
      until: MIDNIGHT,
      tallies: [],
      write: () => undefined,
    })
    saved = past.tallies
    await fillSecondTable(rowsOf(steps), {
      registry,
      from: MIDNIGHT,
      until: MIDNIGHT + DAY_MS,
      tallies: saved,
      write: (row) => void table.push(row),
    })
    // The bot reads the tallies back from where they were saved.
    const stored = JSON.parse(JSON.stringify(saved)) as DayTally[]
    ;({ heard } = playToBot(steps))
    ;({ rows: bot, columns } = tableOfBot(heard, stored, MIDNIGHT + DAY_MS))
  }, 120_000)

  it("gives the same numbers to the digit", () => {
    const [ours, theirs] = [sorted(bot), sorted(table)]
    const at = ours.findIndex((row, i) => row !== theirs[i])
    // The first that differs, and not ten thousand of them.
    expect(ours[at]).toEqual(theirs[at])
    expect(ours).toHaveLength(theirs.length)
    expect(theirs.length).toBeGreaterThan(3 * 3_000)
  })

  it("gives a bot that works out a few columns the numbers that the table has in them", () => {
    const only = ["spread_v1", "trade_lean_15s_v1", "volume_bars_move_3_v1"]
    const few = tableOfBot(heard, saved, MIDNIGHT + DAY_MS, { only })
    expect(few.columns).toHaveLength(only.length)
    const names = only.flatMap((column) => [column, rawColumn(column)])
    /** The seconds in which one of them changed. */
    const changes = (rows: readonly TableRow[]) => {
      const last = new Map<unknown, string>()
      return rows.flatMap(({ ticker, ts_ms, ...row }) => {
        const numbers = JSON.stringify(names.map((name) => row[name] ?? null))
        if ((last.get(ticker) ?? NONE) === numbers) return []
        last.set(ticker, numbers)
        return [`${ticker} ${ts_ms} ${numbers}`]
      })
    }
    const NONE = JSON.stringify(names.map(() => null))
    expect(changes(few.rows)).toEqual(changes(table))
    expect(few.rows).toHaveLength(changes(few.rows).length)
    expect(few.rows.length).toBeGreaterThan(3_000)
  })

  it("gives a bot whose tallies came late the numbers of a table that is told when", async () => {
    const late = NOON + 200_000
    const end = NOON + 500_000
    const start = steps.filter(({ at }) => at <= end)
    const fill = async (some: Pick<SecondTableOptions, "tallies" | "late">) => {
      const rows: TableRow[] = []
      const { tallies } = await fillSecondTable(rowsOf(start), {
        ...{ registry, from: MIDNIGHT, until: MIDNIGHT + DAY_MS, ...some },
        write: (row) => void rows.push(row),
      })
      return { rows, tallies }
    }
    const told = await fill({
      tallies: [],
      late: saved.map((tally) => ({ seenTs: late, tally })),
    })
    const mine = tableOfBot(playToBot(start).heard, saved, MIDNIGHT + DAY_MS, {
      late,
    })
    expect(sorted(mine.rows)).toEqual(sorted(told.rows))
    // A day that was measured against less must not be saved.
    expect(told.tallies).toEqual([])
    const inTime = await fill({ tallies: saved })
    const from = (rows: readonly TableRow[]) =>
      sorted(rows.filter(({ ts_ms }) => Number(ts_ms) > late))
    expect(from(told.rows)).toEqual(from(inTime.rows))
    // Until then nothing could be measured against the past, and the raw numbers were there.
    const before = told.rows.filter(
      ({ ticker, ts_ms }) => ticker === TICKER && Number(ts_ms) < late
    )
    expect(before.at(-1)?.[rawColumn("spread_v1")]).toEqual(expect.any(Number))
    expect(before.filter((row) => row.spread_v1 !== null)).toEqual([])
  }, 120_000)

  it("has a number and a value for every variable", () => {
    const empty = columns.filter(
      (column) =>
        !table.some((row) => typeof row[column] === "number") ||
        !table.some((row) => typeof row[rawColumn(column)] === "number")
    )
    expect(empty).toEqual([])
  })

  it("knows nothing where the messages had a hole, and only there", () => {
    const at = (ts: number, column: string) =>
      table.findLast(
        (row) => row.ticker === TICKER && Number(row.recv_ns) / 1e6 <= ts
      )?.[column]
    const [spread, trades] = ["spread_v1", "buy_orders_per_s_1s_v1"]
    for (const [minute, column, other] of [
      [10, null, spread],
      [20, spread, trades],
      [30, trades, spread],
      [40, spread, null],
      [40, trades, null],
    ] as const) {
      const ts = NOON + minute * MINUTE + 2_000
      if (column) expect([minute, at(ts, column)]).toEqual([minute, null])
      if (other)
        expect([minute, at(ts, other)]).toEqual([minute, expect.any(Number)])
      expect([minute, at(ts + 10_000, spread)]).toEqual([
        minute,
        expect.any(Number),
      ])
    }
  })

  it("is what a bot without variables never notices: its events are the same", () => {
    // Nobody in apps/bot listens, so a running bot is the second of the two.
    const [listening, running] = [
      playToBot(steps),
      playToBot(steps, { isHeard: false }),
    ]
    expect(running.heard).toEqual([])
    expect(running.events.length).toBeGreaterThan(10_000)
    expect(
      JSON.stringify(running.events) === JSON.stringify(listening.events)
    ).toBe(true)
  })
})

/**
 * Rows that the lake's own SQL wrote, and not ours: `lake/made-up/tape` holds the raw lines of some made-up seconds around
 * the close of a market, and `apps/lake/sql/variables.test.mjs` turns them into `lake/made-up/rows.txt` with the
 * loader's SQL and with the two questions of `lake/`. Both are made again when something here changes:
 *
 *   (cd packages/live && npx vitest run src/variables/parity.test.ts -u)
 *   WRITE=yes CLICKHOUSE=<path of the program> node --test apps/lake/sql/variables.test.mjs
 */
describe("the rows as the lake writes them", () => {
  const made = join(import.meta.dirname, "lake", "made-up")
  const close = closeOf(TICKER) ?? 0
  const from = close - 30_000
  const steps = linesOf(madeUpMarket({ seed: 41, from, seconds: 35 }), from, {
    // After the close every book is asked for once more.
    askedAt: close + 2_000,
    lost: [
      { channel: "orderbook_delta", at: from + 8_000 },
      { channel: "trade", at: from + 14_000 },
    ],
    down: [from + 20_000, from + 21_000],
  })
  const rows = readFileSync(join(made, "rows.txt"), "utf8")
    .split("\n")
    .filter((line) => line !== "")
  const fill = async (some: readonly LakeRow[]) => {
    const table: TableRow[] = []
    await fillSecondTable(some, {
      registry,
      from: MIDNIGHT,
      until: MIDNIGHT + DAY_MS,
      tallies: [],
      write: (row) => void table.push(row),
    })
    return sorted(table)
  }

  it("come from these raw lines", async () => {
    for (const [name, text] of tapeOf(steps))
      await expect(text).toMatchFileSnapshot(join(made, name))
  })

  it("have their numbers as numbers, and none loses a digit", () => {
    expect(rows[0]).toMatch(/"recv_ns":\d{19},/)
    expect(rows.map((line) => parseLakeRow(line).recv_ns)).toEqual(
      rows.map((line) => /"recv_ns":(\d+)/.exec(line)?.[1])
    )
    const change = rows.find((line) => line.includes('"book_changes"')) ?? ""
    expect(change).toMatch(/"price":0\.\d+,/)
    expect(parseLakeRow(change).price).toMatch(/^0\.\d+$/)
  })

  it("give the same seconds as the bot hears, up to the close and no further", async () => {
    const table = await fill(rows.map(parseLakeRow))
    const { heard } = playToBot(steps, { follow: [TICKER] })
    expect(table).toEqual(sorted(tableOfBot(heard, [], MIDNIGHT + DAY_MS).rows))
    const market = table.filter((row) => row.includes(TICKER))
    expect(market.length).toBeGreaterThan(20)
    expect(market.at(-1)).toContain(`"${close}000000"`)
    // What the big test makes by itself is what the lake makes.
    expect(table).toEqual(await fill(rowsOf(steps)))
  })
})
