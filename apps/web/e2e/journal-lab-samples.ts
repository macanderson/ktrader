/**
 * Stored records for the browser tests of the Journal, the Lab and the playbook
 * card. Every number is made up from a seed: none of it is market data.
 *
 * The records are written by the same code that writes the real ones, into
 * stand-ins that live in this process: `memoryStore()` for file storage and a
 * Postgres in memory for the database. `app/journal/sources.ts` reads them only
 * on a server started with `KTRADER_SAMPLE_RECORDS=1`, never on Vercel, and only
 * for a request that names one of them in a cookie.
 */
import { createRequire } from "node:module"
import path from "node:path"

import type {
  Outcome,
  SavedPick,
  SizeTier,
  TierResult,
  Verdict,
} from "@ktrader/core"
import { createRandom } from "@ktrader/core/testing/random"
import {
  type Db,
  type DocumentStore,
  flushJournal,
  getViewer,
  memoryStore,
  recordMinute,
  type Viewer,
} from "@ktrader/db"
import { ensureSchema, onPool } from "@ktrader/db/client"
import type { Minute } from "@ktrader/db/journal"
import { outcome, prediction, tierResult } from "@ktrader/db/testing/samples"
import { formatEvent, formatMarket } from "@ktrader/kalshi/tickers"
import { advancePlaybook, PLAYBOOKS } from "@ktrader/live/playbook"
import { fakePast } from "@ktrader/live/testing/fake-past"
import { advanceTrust } from "@ktrader/live/trust"

import type { Sources } from "@/app/journal/sources"

const MINUTE = 60_000
const WINDOW = 15 * MINUTE
const HOUR = 60 * MINUTE

/** Weeks after the owner opened the sealed weeks, on 28 December 2026. */
const LATER = Date.UTC(2027, 0, 17)
/** A Sunday in the middle of the sealed weeks, seven minutes past noon in New York. */
const SEALED = Date.UTC(2026, 11, 20, 17, 7)

/** What a browser test may ask for by name, and what time it is there. */
export const SAMPLE_CLOCKS = {
  /** In the sealed weeks. Some of what finished in the last 30 days is sealed, some is not. */
  sealed: SEALED,
  /** The same records an hour on, when no job has run since. */
  behind: SEALED + HOUR,
  /** When nothing has been sealed for weeks. */
  opened: LATER + 7 * MINUTE,
  /** No store answers. */
  failed: SEALED,
} as const
export type SampleName = keyof typeof SAMPLE_CLOCKS

const isSample = (name: string): name is SampleName =>
  Object.hasOwn(SAMPLE_CLOCKS, name)

interface Contract {
  series: "KXBTC15M" | "KXBTCD"
  ticker: string
  eventTicker: string
  kind: "updown" | "above"
  openTs: number
  closeTs: number
  floorStrike: number
}

const windowClosing = (closeTs: number): Contract => ({
  series: "KXBTC15M",
  ticker: formatMarket({
    series: "KXBTC15M",
    closeTs,
    strike: { kind: "updown" },
  }),
  eventTicker: formatEvent("KXBTC15M", closeTs),
  kind: "updown",
  openTs: closeTs - WINDOW,
  closeTs,
  floorStrike: 90_000,
})

const levelClosing = (closeTs: number, floor: number): Contract => ({
  series: "KXBTCD",
  ticker: formatMarket({
    series: "KXBTCD",
    closeTs,
    strike: { kind: "above", floor },
  }),
  eventTicker: formatEvent("KXBTCD", closeTs),
  kind: "above",
  openTs: closeTs - HOUR,
  closeTs,
  floorStrike: floor,
})

/** Every contract that closes from `from` up to and including `to`. */
function contractsBetween(from: number, to: number): Contract[] {
  const contracts: Contract[] = []
  for (let closeTs = from; closeTs <= to; closeTs += WINDOW) {
    contracts.push(windowClosing(closeTs))
    if (closeTs % HOUR === 0)
      for (const floor of [89_749.99, 89_999.99, 90_249.99])
        contracts.push(levelClosing(closeTs, floor))
  }
  return contracts
}

const clamp = (odds: number): number => Math.min(0.97, Math.max(0.03, odds))

const TIERS: readonly SizeTier[] = ["retail", "mid", "whale", "mega"]

/** What is written about one contract, by the minute it is written in. */
function rowsFor(
  contract: Contract,
  until: number
): Map<number, Partial<Minute>> {
  const { series, ticker, eventTicker, kind, openTs, closeTs, floorStrike } =
    contract
  // A seed of its own, so that a contract gets the same numbers whenever the writing stops.
  const random = createRandom(closeTs / MINUTE + Math.floor(floorStrike))
  const minutes = new Map<number, Partial<Minute>>()
  const at = (ts: number): Partial<Minute> => {
    const minute = minutes.get(ts) ?? {}
    minutes.set(ts, minute)
    return minute
  }
  // What the chance really is, and two views of it: ours is a little closer.
  const chance = clamp(0.5 + 0.28 * random.normal())
  const model = clamp(chance + 0.07 * random.normal())
  const market = clamp(chance + 0.1 * random.normal())
  const blended = clamp(0.6 * model + 0.4 * market)
  const ask = Math.round(market * 100) * 100 + 100
  const edge = blended - ask / 10_000
  const verdict: Verdict =
    Math.abs(edge) > 0.12
      ? {
          kind: "trade",
          side: edge > 0 ? "yes" : "no",
          price: edge > 0 ? ask : 10_000 - ask + 200,
          maxPrice: edge > 0 ? ask + 200 : 10_000 - ask + 400,
          edge: Math.abs(edge),
          contracts: 5,
        }
      : { kind: "wait", reason: "fair_price" }
  // The likely finish by our own odds, and a price that leaves something over by Kalshi's too.
  const finish = model >= 0.5 ? "yes" : "no"
  const worth =
    finish === "yes" ? Math.min(model, market) : 1 - Math.max(model, market)
  const pick: SavedPick = {
    finish,
    side: finish,
    buyUpTo: Math.max(100, Math.floor(worth * 100) * 100 - 400),
    sellFrom: null,
    confidence: "unproven",
  }
  // In the last minutes the price of every third window falls, and that of another third rises.
  const move = (((closeTs / WINDOW) % 3) - 1) * 800
  // One a minute in real life. Three are enough to tell the lists apart.
  for (const left of [10, 5, 2]) {
    const ts = closeTs - left * MINUTE
    if (ts > until) continue
    const drift = (left - 5) * 0.004
    const offer = left === 2 ? Math.min(9_900, Math.max(300, ask + move)) : ask
    ;(at(ts).predictions ??= []).push(
      prediction({
        ticker,
        eventTicker,
        seriesTicker: series,
        kind,
        ts,
        closeTs,
        floorStrike,
        index: null,
        indexSource: "official",
        bid: offer - 200,
        ask: offer,
        model: clamp(model + drift),
        market,
        blended: clamp(blended + drift),
        verdict: left === 5 ? verdict : { kind: "wait", reason: "fair_price" },
        pick,
        features: [],
        modelVersion: "sample-1",
      })
    )
  }
  const settledTs = closeTs + MINUTE
  if (settledTs > until) return minutes
  const result: Outcome["result"] = random.uniform() < chance ? "yes" : "no"
  ;(at(settledTs).outcomes ??= []).push(
    outcome({
      ticker,
      eventTicker,
      seriesTicker: series,
      kind,
      openTs,
      closeTs,
      floorStrike,
      settledAt: result === "yes" ? floorStrike + 40 : floorStrike - 40,
      result,
      volume: 1_000 + Math.round(4_000 * random.uniform()),
      settledTs,
    })
  )
  const results: TierResult[] = TIERS.map((tier, i) => {
    const size = 400_000_000 * 4 ** i * (0.5 + random.uniform())
    // The bigger the orders, the more often they were on the right side.
    const right = random.uniform() < 0.44 + 0.07 * i
    const yes = Math.round(size * (result === "yes" ? 0.62 : 0.38))
    return tierResult(tier, {
      ticker,
      closeTs,
      orders: Math.round(40 / (i + 1) + 10 * random.uniform()),
      yes,
      no: Math.round(size) - yes,
      profit: Math.round(size * (right ? 0.11 : -0.13) * random.uniform()),
      after60s: 20 * (random.uniform() - 0.45),
    })
  })
  ;(at(settledTs).tierResults ??= []).push(...results)
  return minutes
}

/**
 * Writes the journal the way the minute job does, a minute at a time, after
 * `from` and up to `until`: the half day before the windows are sealed, half a
 * day in which only they are, and the eight hours before `until`.
 */
async function writeJournal(
  store: DocumentStore,
  from: number,
  until: number,
  now: number
): Promise<void> {
  const contracts = [
    // Before 6 December: nothing is sealed yet.
    ...contractsBetween(Date.UTC(2026, 11, 5, 12), Date.UTC(2026, 11, 6)),
    // From 6 December the windows are sealed. The hourly contracts never are.
    ...contractsBetween(Date.UTC(2026, 11, 16, 12), Date.UTC(2026, 11, 17)),
    // The last hours. In the sealed weeks their windows are sealed.
    ...contractsBetween(
      Math.floor(now / HOUR) * HOUR - 8 * HOUR,
      Math.floor(now / WINDOW) * WINDOW + WINDOW
    ),
  ]
  const minutes = new Map<number, Partial<Minute>>()
  for (const contract of contracts)
    for (const [ts, rows] of rowsFor(contract, until)) {
      const minute = minutes.get(ts) ?? {}
      minutes.set(ts, {
        predictions: [
          ...(minute.predictions ?? []),
          ...(rows.predictions ?? []),
        ],
        outcomes: [...(minute.outcomes ?? []), ...(rows.outcomes ?? [])],
        tierResults: [
          ...(minute.tierResults ?? []),
          ...(rows.tierResults ?? []),
        ],
      })
    }
  for (const [ts, rows] of [...minutes].sort(([a], [b]) => a - b))
    if (ts > from) await recordMinute(store, ts, rows)
}

/** Follows the nightly learner and the playbook up to `now`, on made-up windows. */
async function learn(
  store: DocumentStore,
  viewer: Viewer,
  now: number
): Promise<void> {
  while (
    await advanceTrust(store, "KXBTC15M", fakePast({ ours: 0.7 }).load, now)
  );
  while (
    await advanceTrust(store, "KXBTCD", fakePast({ ours: 0.75 }).load, now)
  );
  while (
    await advancePlaybook(
      store,
      viewer,
      PLAYBOOKS.KXBTC15M,
      fakePast({ ours: 0.7 }).load,
      now
    )
  );
}

interface PostgresInMemory {
  db: Db
}

/**
 * A Postgres inside this process, reached through the same driver as the real
 * one: `openTestDatabase` of `@ktrader/db`, without the parts that need a test
 * runner. PGlite is a development dependency of `packages/db`, so it is looked
 * up there when it is needed and is never part of the built app.
 */
export async function openPostgres(): Promise<PostgresInMemory> {
  type Pool = Parameters<typeof onPool>[0]
  interface Config {
    connection: { parse(query: object): void }
  }
  const fromDb = createRequire(
    path.join(process.cwd(), "..", "..", "packages", "db", "package.json")
  )
  const load = <T>(name: string): T => fromDb(name) as T
  const { PGlite } = load<{ PGlite: { create(): Promise<object> } }>(
    "@electric-sql/pglite"
  )
  const { createPgConfig } = load<{
    createPgConfig(postgres: object): Config
  }>("@electric-sql/pglite/node-postgres")
  const pg = load<{
    Client: new (config: Config) => object
    Pool: new (config: object) => Pool
  }>("pg")
  const postgres = await PGlite.create()
  class InProcessClient extends pg.Client {
    constructor() {
      const config = createPgConfig(postgres)
      const parse = config.connection.parse.bind(config.connection)
      // Drizzle puts its result parsers in `types`, where PGlite's adapter expects a list of type ids.
      config.connection.parse = (query: object) => {
        parse({ ...query, types: undefined })
      }
      super(config)
    }
  }
  // One at a time: every connection ends up in the same single session.
  const pool = new pg.Pool({
    Client: InProcessClient,
    max: 1,
    idleTimeoutMillis: 0,
  })
  const db = onPool(pool)
  await ensureSchema(db)
  return { db }
}

interface Records {
  viewer: Viewer
  db: Db
  store: DocumentStore
}

/** Everything the jobs would have written by `now`, with the last quarter of an hour not copied yet. */
async function writeRecords(now: number): Promise<Records> {
  const viewer = await getViewer()
  const { db } = await openPostgres()
  const store = memoryStore()
  const copiedAt = Math.floor(now / WINDOW) * WINDOW - WINDOW
  await writeJournal(store, -Infinity, copiedAt, now)
  // One run copies 200 documents at most, and there is one every quarter of an hour.
  let waiting = Infinity
  for (let at = copiedAt - 8 * WINDOW; at <= copiedAt; at += WINDOW)
    ({ waiting } = await flushJournal(store, at, () => Promise.resolve(db)))
  if (waiting > 0) throw new Error("The journal was not copied in full.")
  await writeJournal(store, copiedAt, now, now)
  await learn(store, viewer, now)
  return { viewer, db, store }
}

// On `globalThis`, because a built server keeps pages and routes in bundles of their own.
const kept = globalThis as {
  ktraderSampleRecords?: Partial<Record<SampleName, Promise<Records>>>
}

const records = (name: SampleName): Promise<Records> =>
  ((kept.ktraderSampleRecords ??= {})[name] ??= writeRecords(
    SAMPLE_CLOCKS[name]
  ))

const noAnswer = (): Promise<never> =>
  Promise.reject(new Error("This stand-in does not answer."))

const brokenStore: DocumentStore = {
  kind: "blob",
  read: noAnswer,
  write: noAnswer,
  compareAndSwap: noAnswer,
  list: noAnswer,
  remove: noAnswer,
}

/** The stand-in with this name. Throws for a name that is not one. */
export async function sampleSources(name: string): Promise<Sources> {
  if (!isSample(name)) throw new Error(`There is no stand-in called ${name}.`)
  const now = SAMPLE_CLOCKS[name]
  if (name === "failed")
    return {
      sample: name,
      now,
      viewer: await getViewer(),
      store: brokenStore,
      openDb: noAnswer,
    }
  const { viewer, db, store } = await records(
    name === "behind" ? "sealed" : name
  )
  return { sample: name, now, viewer, store, openDb: () => Promise.resolve(db) }
}
