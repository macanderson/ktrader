/**
 * For the tests of `LiveVariables`: a made-up hour of Kalshi's messages through the bot's socket
 * and through the table of the lake (`@ktrader/live/variables/made-up-hour`), and made-up models and
 * tallies. Every number of it is made up. No market data.
 */
import { generateKeyPairSync } from "node:crypto"

import { modelHash } from "@ktrader/core/models/model"
import type { ModelInput, VariableModel } from "@ktrader/core/models/model"
import type { ScoreRows } from "@ktrader/core/models/score"
import type { MarketEvent } from "@ktrader/core/variables/events"
import { DAY_MS, newTally } from "@ktrader/core/variables/past"
import type { DayTally } from "@ktrader/core/variables/past"
import { columnOf, createRegistry } from "@ktrader/core/variables/registry"
import type { Registry } from "@ktrader/core/variables/registry"
import { createSeconds } from "@ktrader/core/variables/seconds"
import {
  inOrder,
  madeUpMarket,
  MORE_SETTINGS,
  NOON,
  TICKER,
} from "@ktrader/core/variables/testing"
import { closeOf } from "@ktrader/kalshi/tickers"
import { memoryStore } from "@ktrader/db/blob"
import type { DocumentStore } from "@ktrader/db/blob"
import { saveModelFile } from "@ktrader/db/model-files"
import { KalshiSocket } from "@ktrader/kalshi/socket"
import { ScriptLine } from "@ktrader/kalshi/testing/script-line"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"
import {
  dayNamed,
  keepRegistry,
  nameOfDay,
  tallyDocument,
} from "@ktrader/live/variables/tallies"
import type { Step } from "@ktrader/live/variables/made-up-hour"

import { LiveVariables } from "../live-variables"
import type { LiveVariablesOptions } from "../live-variables"

export const MIDNIGHT = NOON - (NOON % DAY_MS)
export const OTHER = "KXTEST15M-30JAN021230-30"
export const SERIES = "KXTEST15M"
export const registry = createRegistry(MORE_SETTINGS)

/** Two contracts of one series and the index, as in the parity test of packages/live. */
export const hourFrom = (from: number, seconds: number, seed: number) =>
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

/** What a bot's socket tells of those messages, played at the moments they came. */
export function heardBy(steps: readonly Step[]): MarketEvent[] {
  const clock = new StepClock((steps[0]?.at ?? NOON) - 1_000)
  const line = new ScriptLine()
  const heard: MarketEvent[] = []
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
    series: [SERIES],
    onEvent: () => undefined,
    onMarketEvent: (event) => heard.push(event),
  })
  socket.follow({ books: [TICKER, OTHER], trades: [TICKER, OTHER] })
  socket.start()
  const sids = new Map<string, number>()
  let answered = 0
  for (const step of steps) {
    clock.runUntil(step.at)
    if (step.type === "connected") line.open()
    else if (step.type === "disconnected") line.drop()
    else if (step.type === "subscribed") {
      for (const { id, cmd, params } of line.sent.slice(answered)) {
        if (cmd !== "subscribe") continue
        const [channel] = (params as { channels: string[] }).channels
        sids.set(channel ?? "", Number(id))
        line.hear({ id, type: "subscribed", msg: { channel, sid: id } })
      }
      answered = line.sent.length
    } else if (!step.isOwn) {
      const { channel, kind, seq, msg, sentTs } = step
      const sid = sids.get(channel)
      line.hear({ type: kind, sid, seq, msg, sending_ts_ms: sentTs })
    }
  }
  // Stopping is a gap, too, and the hour goes on after its last message.
  const told = [...heard]
  socket.stop()
  return told
}

/** Switches the tallies on for these assets and saves them, as the nightly job does. */
export async function keptStore(
  tallies: readonly DayTally[],
  {
    of = registry,
    assets = [SERIES, "TESTI"],
    since = MIDNIGHT - 2 * DAY_MS,
    store = memoryStore(),
  }: {
    of?: Registry
    assets?: string[]
    since?: number
    store?: DocumentStore
  } = {}
): Promise<DocumentStore> {
  await keepRegistry(
    store,
    {
      variables: of.settings,
      assets: assets.map((asset) => ({
        asset,
        of: asset.startsWith("KX") ? "market" : "index",
        since: nameOfDay(since / DAY_MS),
        skip: [],
      })),
    },
    NOON
  )
  for (const tally of tallies)
    await tallyDocument(of, tally.asset, tally.day).save(store, tally)
  return store
}

/** Tallies without a number: enough for a model that reads raw numbers alone. */
export const emptyTallies = (
  days: readonly number[],
  assets: readonly string[] = [SERIES, "TESTI"],
  of: Registry = registry
): DayTally[] =>
  assets.flatMap((asset) => days.map((day) => newTally(asset, day, of.id)))

export const dayBefore = (days: number): number =>
  dayNamed(nameOfDay(MIDNIGHT / DAY_MS - days))

export const input = (
  column: string,
  of: ModelInput["of"] = "market",
  part: ModelInput["part"] = "raw",
  own: Partial<ModelInput> = {}
): ModelInput => ({
  ...{ column, of, part, center: 0, scale: 1, clip: 1, weight: 0.01 },
  ...own,
})

export function modelWith(
  inputs: readonly ModelInput[],
  { of = registry, asset = SERIES } = {}
): VariableModel {
  return {
    schemaVersion: 1,
    registry: {
      id: of.id,
      variables: of.settings,
      columns: of.variables.map(columnOf),
    },
    asset,
    base: { pricing: "nightly" },
    form: { kind: "line", intercept: 0, inputs },
  }
}

/** Reads one number of each stream: the book, the trades, the index. */
export const STREAMS_MODEL = modelWith([
  input("spread_v1", "market", "raw", { center: 200, scale: 200 }),
  input("buy_orders_per_s_60s_v1"),
  input("index_move_per_s_5s_v1", "index", "raw", { scale: 1e-4 }),
])

/** Every column of the registry, raw and against the past. */
export const EVERY_COLUMN = modelWith(
  registry.variables.flatMap((variable) =>
    (["raw", "value"] as const).map((part) =>
      input(columnOf(variable), variable.of, part)
    )
  )
)

/** The odds of a model move with what is in the book and the index. */
export const MOVING_MODEL = modelWith([
  input("bid_volume_v1", "market", "raw", {
    ...{ center: 30, scale: 30, clip: 3, weight: 0.4 },
  }),
  input("ask_volume_v1", "market", "raw", {
    ...{ center: 30, scale: 30, clip: 3, weight: -0.4 },
  }),
  input("index_move_per_s_5s_v1", "index", "raw", {
    ...{ scale: 5e-5, clip: 3, weight: 0.3 },
  }),
])

export async function save(
  store: DocumentStore,
  model: VariableModel
): Promise<string> {
  await saveModelFile(store, model, NOON)
  return modelHash(model)
}

/** `LiveVariables` on made time, with what it logs, and a count of the runners it makes. */
export function rig(
  store: DocumentStore,
  start: number,
  create: typeof createSeconds = createSeconds
) {
  const clock = new StepClock(start)
  const lines: string[] = []
  const runners: ReturnType<typeof createSeconds>[] = []
  const heard: MarketEvent[] = []
  const timers = { started: 0, stopped: 0 }
  const options: LiveVariablesOptions = {
    store,
    now: clock.now,
    timers: {
      after: clock.timers.after,
      every(ms, run) {
        timers.started += 1
        const stop = clock.timers.every(ms, run)
        return () => {
          timers.stopped += 1
          stop()
        }
      },
    },
    log: (_level, message) => void lines.push(message),
    create: (of) => {
      const made = create(of)
      const runner = {
        ...made,
        hear: (event: MarketEvent) => {
          heard.push(event)
          return made.hear(event)
        },
      }
      runners.push(runner)
      return runner
    },
  }
  const variables = new LiveVariables(options)
  /** Lets the reads end and looks again, a second later each time. */
  const settle = async (times = 3): Promise<void> => {
    for (let i = 0; i < times; i++) {
      await variables.settled()
      clock.runUntil(clock.now() + 1_000)
      variables.advance(clock.now())
    }
    await variables.settled()
  }
  return { variables, clock, lines, runners, heard, timers, settle }
}

/** The numbers of the table as `score` takes them: the newest row of the market and of the index up to `t`. */
export function tableRows(
  table: readonly Record<string, string | number | null>[],
  of: Registry = registry
): (ticker: string, t: number) => ScoreRows {
  const columns = createSeconds({
    registry: of,
    tallies: () => [],
    closeOf: () => null,
  }).columns
  const byKey = new Map<string, (typeof table)[number][]>()
  for (const row of table) {
    const key = String(row.ticker)
    byKey.set(key, [...(byKey.get(key) ?? []), row])
  }
  const newest = (key: string, kind: "market" | "index", t: number) => {
    const row = byKey.get(key)?.findLast((one) => Number(one.ts_ms) <= t)
    if (!row) return null
    const read = (suffix: string) =>
      columns[kind].map((name) => row[`${name}${suffix}`] as number | null)
    return { of: key, raw: read("_raw"), value: read("") }
  }
  return (ticker, t) => ({
    ticker,
    registry: of.id,
    columns,
    market: newest(ticker, "market", t),
    index: newest("TESTI", "index", t),
  })
}

export const SECOND = 1_000
export const ASIDE = "KXASIDE15M-30JAN021215-15"
export const PAST = [dayBefore(2), dayBefore(1)]
export const ALL_ASSETS = [SERIES, "KXASIDE15M", "TESTI", "TESTJ"]

/** A market and its index, and a second market that opens after 90 s. */
export const events = (from = NOON, ticker = TICKER): MarketEvent[] =>
  inOrder([
    ...madeUpMarket({ seed: 3, from, seconds: 900, ticker }),
    ...madeUpMarket({
      seed: 4,
      from: from + 90 * SECOND,
      seconds: 600,
      ticker: OTHER,
      index: null,
    }),
  ])

/** Made-up time runs through the events, with the timer of `LiveVariables` on it. */
export function feeder(
  one: ReturnType<typeof rig>,
  all: readonly MarketEvent[] = events()
) {
  let next = 0
  return (until: number): void => {
    for (; next < all.length; next++) {
      const event = all[next]
      if (!event || event.seenTs > until) break
      one.clock.runUntil(event.seenTs)
      one.variables.hear(event)
    }
    one.clock.runUntil(until)
  }
}

export async function wanting(
  {
    store,
    start = NOON,
    create,
  }: {
    store?: DocumentStore
    start?: number
    create?: typeof createSeconds
  } = {},
  model = STREAMS_MODEL
) {
  const kept = store ?? (await keptStore(emptyTallies(PAST)))
  const hash = await save(kept, model)
  const one = rig(kept, start - SECOND, create)
  one.variables.want(hash, SERIES, "TESTI")
  await one.settle(1)
  const at = (ticker = TICKER) =>
    one.variables.oddsOf(hash, ticker, one.clock.now(), 0.5)
  return { ...one, hash, store: kept, at }
}

export const missingColumn = (answer: { missing: unknown }): string | null =>
  (answer.missing as { column?: string } | null)?.column ?? null

/** A whole book that the runner cannot read: it throws. */
export const broken = (ticker: string, seenTs: number): MarketEvent =>
  ({ type: "book", ticker, ts: seenTs, seenTs }) as unknown as MarketEvent

/** What the table has of `column` for this market or index at `now`, by the events that had arrived. */
export function tableHas(
  all: readonly MarketEvent[],
  now: number,
  column: string,
  of: "market" | "index" = "market",
  name = TICKER,
  made: Registry = registry
): number | null {
  const seconds = createSeconds({
    registry: made,
    closeOf,
    tallies: () => emptyTallies(PAST, ALL_ASSETS, made),
  })
  for (const event of all) if (event.seenTs <= now) seconds.hear(event)
  seconds.advance(now)
  const row = seconds.latest(name)
  return row?.raw[seconds.columns[of].indexOf(column)] ?? null
}
