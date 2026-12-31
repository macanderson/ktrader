/**
 * The proof that a variable is the same number in the lab and in the bot: one made-up hour of
 * Kalshi's messages goes both ways, and every number of every second has to be equal.
 *
 *   the bot:  messages -> KalshiSocket -> onMarketEvent -> createSeconds
 *   the lab:  messages -> rows of the lake -> fillSecondTable
 */
import { generateKeyPairSync } from "node:crypto"

import type { MarketEvent } from "@ktrader/core/variables/events"
import { DAY_MS } from "@ktrader/core/variables/past"
import type { DayTally } from "@ktrader/core/variables/past"
import { createRegistry } from "@ktrader/core/variables/registry"
import { createSeconds } from "@ktrader/core/variables/seconds"
import {
  inOrder,
  madeUpMarket,
  NOON,
  TEST_SETTINGS,
  TICKER,
} from "@ktrader/core/variables/testing"
import { KalshiSocket } from "@ktrader/kalshi/socket"
import type { SocketEvent } from "@ktrader/kalshi/socket"
import { ScriptLine } from "@ktrader/kalshi/testing/script-line"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import { beforeAll, describe, expect, it } from "vitest"

import { linesOf, rowsOf } from "./made-up-hour"
import type { Holes, Step } from "./made-up-hour"
import { fillSecondTable, rawColumn, toTableRow } from "./second-table"
import type { TableRow } from "./second-table"

const MINUTE = 60_000
const HOUR = 3_600
const MIDNIGHT = NOON - (NOON % DAY_MS)
const OTHER = "KXTEST15M-30JAN021230-30"
const registry = createRegistry(TEST_SETTINGS)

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
function playToBot(steps: readonly Step[], isHeard = true) {
  const clock = new StepClock(NOON - 1_000)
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
  socket.follow({ books: [TICKER, OTHER], trades: [TICKER, OTHER] })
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

const sorted = (rows: readonly TableRow[]): string[] =>
  rows.map((row) => JSON.stringify([row.recv_ns, row.ticker, row])).sort()

describe("one hour through the bot and through the lab", () => {
  const steps = linesOf(hourFrom(NOON, HOUR, 31), NOON, HOLES)
  let saved: DayTally[]
  const table: TableRow[] = []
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
    const seconds = createSeconds({
      registry,
      tallies: (asset) => stored.filter((one) => one.asset === asset),
    })
    const { heard } = playToBot(steps)
    bot = [
      ...heard.flatMap((event) => seconds.hear(event)),
      ...seconds.advance(MIDNIGHT + DAY_MS + 1),
    ].map((row) => toTableRow(row, seconds.columns, registry.id))
    columns = [...seconds.columns.market, ...seconds.columns.index]
  }, 120_000)

  it("gives the same numbers to the digit", () => {
    const [ours, theirs] = [sorted(bot), sorted(table)]
    const at = ours.findIndex((row, i) => row !== theirs[i])
    // The first that differs, and not ten thousand of them.
    expect(ours[at]).toEqual(theirs[at])
    expect(ours).toHaveLength(theirs.length)
    expect(theirs.length).toBeGreaterThan(3 * 3_000)
  })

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
    const [listening, running] = [playToBot(steps), playToBot(steps, false)]
    expect(running.heard).toEqual([])
    expect(running.events.length).toBeGreaterThan(10_000)
    expect(
      JSON.stringify(running.events) === JSON.stringify(listening.events)
    ).toBe(true)
  })
})
