/**
 * The journal: what was predicted every minute, and what came of it.
 *
 * Each minute becomes one small document in the document store, which can take a
 * write a minute for cents a month. Every quarter of an hour the new documents
 * are copied to Postgres, where the permanent journal lives, so that the database
 * can sleep in between. A document stays for some hours after it was copied, so
 * that the newest predictions and their results can be shown without waking it.
 *
 * Postgres gets the predictions that a page reads (`isForPostgres`), because all of
 * them would fill it within weeks. Before a document goes, everything in it moves to
 * the archive in the document store: one compressed file for each hour.
 *
 * Every step can be repeated: rows have natural keys, a row that is already there
 * wins, and nothing is deleted before Postgres has confirmed it.
 */
import { gunzipSync, gzipSync } from "node:zlib"

import type {
  Confidence,
  Impact,
  MarketKind,
  NewsItem,
  NewsTopic,
  Outcome,
  ParentOrder,
  Prediction,
  SavedPick,
  SavedSpot,
  Side,
  SizeTier,
  TierResult,
  Verdict,
} from "@ktrader/core"
import { predictionId } from "@ktrader/core/records/prediction"
import { and, eq, gt, isNull, lte, sql } from "drizzle-orm"

import type { DocumentStore } from "./blob"
import {
  byKind,
  type Check,
  isAmount,
  isBoolean,
  isCount,
  isId,
  isInteger,
  isMoment,
  isNumber,
  isOdds,
  isPrice,
  isText,
  listOf,
  oneOf,
  orNull,
  recordOf,
  shape,
} from "./check"
import { type Db, getDb, sqlState } from "./client"
import {
  fromJson,
  jsonDocument,
  type JsonDocument,
  updateDocument,
} from "./documents"
import { copyPayouts } from "./payouts"
import { unlessMissing } from "./refusals"
import { chunks, incoming, ROWS_AT_ONCE } from "./rows"
import {
  newsItems,
  outcomes,
  predictions,
  predictionsWithoutSpot,
  tierResults,
  whaleOrders,
} from "./schema"

export interface Minute {
  predictions: Prediction[]
  outcomes: Outcome[]
  tierResults: TierResult[]
  whaleOrders: ParentOrder[]
  news: NewsItem[]
}

const isKind = oneOf<MarketKind>({
  updown: true,
  above: true,
  range: true,
  other: true,
})
const isSide = oneOf<Side>({ yes: true, no: true })
const isTier = oneOf<SizeTier>({
  retail: true,
  mid: true,
  whale: true,
  mega: true,
})

const isPick = shape<SavedPick>({
  finish: isSide,
  side: isSide,
  buyUpTo: orNull(isPrice),
  sellFrom: orNull(isPrice),
  confidence: oneOf<Confidence>({
    against: true,
    unproven: true,
    unknown: true,
    margin: true,
    backed: true,
  }),
})

const isSpot = shape<SavedSpot>({
  price: isAmount,
  venue: isId,
  ts: isMoment,
})

const hasPredictionFields = shape<Prediction>({
  id: isId,
  ticker: isId,
  eventTicker: isId,
  seriesTicker: isId,
  kind: isKind,
  ts: isMoment,
  closeTs: isMoment,
  floorStrike: orNull(isNumber),
  capStrike: orNull(isNumber),
  index: orNull(isNumber),
  indexSource: oneOf({ official: true, estimate: true }),
  spot: orNull(isSpot),
  bid: orNull(isPrice),
  ask: orNull(isPrice),
  model: orNull(isOdds),
  market: orNull(isOdds),
  blended: orNull(isOdds),
  verdict: byKind<Verdict>({
    trade: {
      side: isSide,
      price: isPrice,
      maxPrice: isPrice,
      edge: isNumber,
      contracts: isNumber,
    },
    wait: {
      reason: oneOf({
        fair_price: true,
        unproven: true,
        no_quote: true,
        wide_spread: true,
        stale_data: true,
        no_model: true,
        just_opened: true,
        closing: true,
        news_window: true,
        no_room: true,
      }),
    },
  }),
  pick: orNull(isPick),
  features: listOf(isNumber),
  featureVersion: isCount,
  modelVersion: isText,
})
/** Postgres keeps the ticker and the minute instead of the id, so the id may not say anything else. */
const isPrediction: Check<Prediction> = (value): value is Prediction =>
  hasPredictionFields(value) &&
  value.id === predictionId(value.ticker, value.ts)

const isOutcome = shape<Outcome>({
  ticker: isId,
  eventTicker: isId,
  seriesTicker: isId,
  kind: isKind,
  openTs: isMoment,
  closeTs: isMoment,
  floorStrike: orNull(isNumber),
  capStrike: orNull(isNumber),
  settledAt: orNull(isNumber),
  result: isSide,
  volume: isNumber,
  settledTs: isMoment,
})

const isTierResult = shape<TierResult>({
  ticker: isId,
  closeTs: isMoment,
  tier: isTier,
  orders: isCount,
  yes: isInteger,
  no: isInteger,
  profit: isInteger,
  after60s: orNull(isNumber),
})

const isOrder = shape<ParentOrder>({
  id: isId,
  ticker: isId,
  ts: isMoment,
  taker: isSide,
  qty: isInteger,
  avgPrice: isNumber,
  worstPrice: isPrice,
  cost: isInteger,
  effective: isInteger,
  tier: isTier,
  prints: isCount,
  levels: isCount,
  sweep: isBoolean,
  tail: isBoolean,
  direction: (value): value is 1 | -1 | 0 =>
    value === 1 || value === -1 || value === 0,
  msToClose: isInteger,
})

const isNews = shape<NewsItem>({
  id: isId,
  ts: isMoment,
  seenTs: isMoment,
  source: isText,
  title: isText,
  url: isText,
  impact: (value): value is Impact => value === 1 || value === 2 || value === 3,
  topics: listOf(
    oneOf<NewsTopic>({
      rates: true,
      inflation: true,
      jobs: true,
      regulation: true,
      exchange: true,
      network: true,
      options: true,
      politics: true,
      market: true,
    })
  ),
})

const isMinute: Check<Minute> = shape<Minute>({
  predictions: listOf(isPrediction),
  outcomes: listOf(isOutcome),
  tierResults: listOf(isTierResult),
  whaleOrders: listOf(isOrder),
  news: listOf(isNews),
})

/**
 * Says of every prediction from before picks or spot prices were saved that it has
 * none. Without that, the minutes that wait while a new version starts would count
 * as damaged, and never reach Postgres.
 */
function withLaterFields(saved: unknown): unknown {
  if (
    typeof saved !== "object" ||
    saved === null ||
    !("predictions" in saved) ||
    !Array.isArray(saved.predictions)
  )
    return saved
  const predictions = saved.predictions.map((row: unknown) =>
    typeof row === "object" && row !== null
      ? { pick: null, spot: null, ...row }
      : row
  )
  return { ...saved, predictions }
}

function parseMinute(saved: unknown): Minute | null {
  const minute = withLaterFields(saved)
  return isMinute(minute) ? minute : null
}

const MINUTE_MS = 60_000
const PREFIX = "journal/"

/** "journal/2026-12-28/13-05.json", in UTC: by name is by time. */
const nameOf = (ts: number): string => {
  const [day = "", time = ""] = new Date(ts).toISOString().split("T")
  return `${PREFIX}${day}/${time.slice(0, 5).replace(":", "-")}.json`
}

/** The start of the minute a document is about. NaN when the name is not one of ours. */
const minuteOf = (name: string): number =>
  Date.parse(
    name
      .slice(PREFIX.length, -".json".length)
      .replace(/^(\d{4}-\d\d-\d\d)\/(\d\d)-(\d\d)$/, "$1T$2:$3:00Z")
  )

const documentOf = (ts: number): JsonDocument<Minute> =>
  jsonDocument(nameOf(ts), parseMinute)

/** The rows that are fit to store. The keys of the others are added to `rejected`. */
function fit<T>(
  rows: readonly T[] | undefined,
  check: Check<T>,
  keyOf: (row: T) => string,
  rejected: string[]
): T[] {
  return (rows ?? []).filter((row) => {
    const good = check(row)
    if (!good) rejected.push(keyOf(row))
    return good
  })
}

/** One row per key: the first one. */
function firsts<T>(rows: readonly T[], keyOf: (row: T) => string): T[] {
  const kept = new Map<string, T>()
  for (const row of rows) if (!kept.has(keyOf(row))) kept.set(keyOf(row), row)
  return [...kept.values()]
}

const byId = ({ id }: { id: string }): string => id
const byTicker = ({ ticker }: { ticker: string }): string => ticker
const byTier = ({ ticker, tier }: TierResult): string => `${ticker} ${tier}`

/** Everything in one, with one row per key. */
const join = (minutes: readonly Minute[]): Minute => ({
  predictions: firsts(
    minutes.flatMap((m) => m.predictions),
    byId
  ),
  outcomes: firsts(
    minutes.flatMap((m) => m.outcomes),
    byTicker
  ),
  tierResults: firsts(
    minutes.flatMap((m) => m.tierResults),
    byTier
  ),
  whaleOrders: firsts(
    minutes.flatMap((m) => m.whaleOrders),
    byId
  ),
  news: firsts(
    minutes.flatMap((m) => m.news),
    byId
  ),
})

const rowsIn = (m: Minute): number =>
  m.predictions.length +
  m.outcomes.length +
  m.tierResults.length +
  m.whaleOrders.length +
  m.news.length

/**
 * Adds rows to the journal of the minute that contains `now`. Running it again
 * changes nothing, and what was predicted first stays. A broken row, say one with
 * a number that is not finite, is left out so that it cannot take the rest with
 * it, and its key is returned.
 */
export async function recordMinute(
  store: DocumentStore,
  now: number,
  input: Partial<Minute>
): Promise<{ rejected: string[] }> {
  const rejected: string[] = []
  const added: Minute = {
    predictions: fit(
      input.predictions?.map((row): Prediction =>
        row.indexSource === "official" ? { ...row, index: null } : row
      ),
      isPrediction,
      byId,
      rejected
    ),
    outcomes: fit(input.outcomes, isOutcome, byTicker, rejected),
    tierResults: fit(input.tierResults, isTierResult, byTier, rejected),
    whaleOrders: fit(input.whaleOrders, isOrder, byId, rejected),
    news: fit(input.news, isNews, byId, rejected),
  }
  await updateDocument(store, documentOf(now), (saved) => {
    const before = join(saved ? [saved] : [])
    const after = join([before, added])
    return rowsIn(after) > rowsIn(before) ? after : null
  })
  return { rejected }
}

/**
 * Everything recorded from the minute of `from` up to and including the minute of
 * `to`, joined. Costs one read per minute and only reaches back some hours: older
 * minutes are in Postgres.
 */
export async function readMinutes(
  store: DocumentStore,
  from: number,
  to: number
): Promise<Minute> {
  const first = Math.floor(from / MINUTE_MS)
  const count = Math.floor(to / MINUTE_MS) - first + 1
  const starts = Array.from(
    { length: count },
    (_, i) => (first + i) * MINUTE_MS
  )
  const found: Minute[] = []
  for (const some of chunks(starts, 10)) {
    const loaded = await Promise.all(
      some.map((ts) => documentOf(ts).load(store))
    )
    found.push(...loaded.flatMap(({ value }) => value ?? []))
  }
  return join(found)
}

/**
 * Which prediction of a contract is scored: the one made with five to six
 * minutes left. The job writes one a minute, so this is one per contract. By
 * then there is something to say, and still time to act on it. A prediction carries the
 * whole ms at which it was made, so `max` is everything below six minutes.
 */
export const SCORED_SECONDS_LEFT = { min: 300, max: 359.999 }

/**
 * Whether a prediction is copied to Postgres. An hour has some fifty contracts, and
 * one row a minute for each of them would be nearly everything the database holds.
 * So it gets every minute of an up or down window, every call to buy, and of every
 * other contract the prediction that is scored and the one before it: a run that
 * comes a moment late or not at all would otherwise leave no trace of the contract.
 * The archive has them all.
 */
export function isForPostgres({
  kind,
  verdict,
  ts,
  closeTs,
}: Prediction): boolean {
  const left = (closeTs - ts) / 1_000
  return (
    kind === "updown" ||
    verdict.kind === "trade" ||
    (left >= SCORED_SECONDS_LEFT.min && left <= SCORED_SECONDS_LEFT.max + 60)
  )
}

const HOUR_MS = 60 * MINUTE_MS
const ARCHIVE = "journal-archive/"
/** "journal-archive/2026-12-28/13.json.gz", in UTC. */
const archiveOf = (hour: number): string => {
  const [day = "", time = ""] = new Date(hour).toISOString().split("T")
  return `${ARCHIVE}${day}/${time.slice(0, 2)}.json.gz`
}

/** The documents of one hour by name, just as they were in the journal. */
type SavedHour = Record<string, unknown>

/**
 * A damaged file throws, so that it is not taken for an empty one and written over.
 * The documents then stay in the journal.
 */
async function loadHour(
  store: DocumentStore,
  hour: number
): Promise<{ saved: SavedHour; etag: string | null }> {
  const name = archiveOf(hour)
  const found = await store.read(name)
  if (!found) return { saved: {}, etag: null }
  try {
    const text = gunzipSync(found.body).toString("utf8")
    return { saved: JSON.parse(text) as SavedHour, etag: found.etag }
  } catch (cause) {
    throw new Error(`${name} is damaged.`, { cause })
  }
}

const hourOf = (ts: number): number => Math.floor(ts / HOUR_MS) * HOUR_MS

/** Everything the archive has of the hour that contains `ts`, joined. */
export async function readArchivedHour(
  store: DocumentStore,
  ts: number
): Promise<Minute> {
  const { saved } = await loadHour(store, hourOf(ts))
  return join(
    Object.keys(saved)
      .sort()
      .flatMap((name) => parseMinute(saved[name]) ?? [])
  )
}

const ARCHIVE_TRIES = 5

/**
 * Adds documents to the file of their hour. Another run may have added some and
 * removed them from the journal in the meantime. Its file must not be written over,
 * so then this one starts again from that.
 */
async function addToHour(
  store: DocumentStore,
  hour: number,
  names: readonly string[]
): Promise<void> {
  for (let attempt = 1; attempt <= ARCHIVE_TRIES; attempt++) {
    // An hour gets old a quarter at a time, and a run can be cut off before it removes anything.
    const { saved, etag } = await loadHour(store, hour)
    const found = await Promise.all(names.map((name) => store.read(name)))
    names.forEach((name, i) => {
      const document = found[i]
      if (!document) return
      const added = fromJson(document.body)
      // A minute that Postgres refused goes early, and can be recorded once more after that.
      const [before, after] = [parseMinute(saved[name]), parseMinute(added)]
      saved[name] = before && after ? join([before, after]) : added
    })
    const body = gzipSync(JSON.stringify(saved))
    if ((await store.compareAndSwap(archiveOf(hour), body, etag)) !== null)
      return
  }
  throw new Error(
    `${archiveOf(hour)} kept changing while it was being updated.`
  )
}

/** Moves documents out of the journal into the archive. None goes before it is there. */
async function archive(
  store: DocumentStore,
  names: readonly string[]
): Promise<void> {
  const hours = new Map<number, string[]>()
  for (const name of names) {
    const hour = hourOf(minuteOf(name))
    hours.set(hour, [...(hours.get(hour) ?? []), name])
  }
  for (const [hour, documents] of hours) {
    await addToHour(store, hour, documents)
    await store.remove(documents)
  }
}

const WINDOW_MS = 15 * MINUTE_MS
/** Results can come hours late, and the first prediction of an hourly contract is made an hour before it closes. */
const KEEP_MS = 8 * 60 * MINUTE_MS
/** Progress is saved after every batch, so a run that is cut off still gets somewhere. */
const BATCH = 25
const MOST_BATCHES = 8
const MB = 1_000_000
/** Neon's free plan refuses writes at 1 GB. The rest is for rules, trials and the bot's history. */
const USUAL_LIMIT_MB = 900
/** From this part of the limit on somebody should hear about it, while there is time to act. */
const NEARLY_FULL = 0.7

/** How much of what the database may hold is used. */
export interface JournalSpace {
  usedBytes: number
  limitBytes: number
  /** When it was measured. */
  ts: number
}

/** The size at which the journal stops being copied: `JOURNAL_LIMIT_MB`, or 900 without a usable one. */
export function journalLimit(
  env: Readonly<Record<string, string | undefined>> = process.env
): number {
  const megabytes = Number(env.JOURNAL_LIMIT_MB?.trim() || NaN)
  return Number.isFinite(megabytes) && megabytes > 0
    ? Math.round(megabytes * MB)
    : USUAL_LIMIT_MB * MB
}

export const isNearlyFull = ({
  usedBytes,
  limitBytes,
}: JournalSpace): boolean => usedBytes >= limitBytes * NEARLY_FULL

export const spaceInWords = ({ usedBytes, limitBytes }: JournalSpace): string =>
  `The database holds ${Math.round(usedBytes / MB)} MB of the ${Math.round(limitBytes / MB)} MB the journal may fill (${Math.floor((100 * usedBytes) / limitBytes)}%). At 100% nothing more is copied into it. docs/jobs.md says how to make room.`

interface Progress {
  /** The quarter of an hour somebody last started a run in. */
  window: number
  /** Which version of each document is in Postgres. */
  done: Record<string, string>
  /** Null before the first look. */
  space: JournalSpace | null
  /** When a run last ended with every document in Postgres. Null when none has. */
  copiedTs: number | null
}

const isProgress = shape<Progress>({
  window: isInteger,
  done: recordOf(isText),
  space: orNull(
    shape<JournalSpace>({
      usedBytes: isNumber,
      limitBytes: isNumber,
      ts: isMoment,
    })
  ),
  copiedTs: orNull(isMoment),
})

const progress = jsonDocument<Progress>("journal-progress.json", (saved) => {
  if (typeof saved !== "object") return null
  // Documents from before the last two were kept do not have them.
  const whole: unknown = { space: null, copiedTs: null, ...saved }
  return isProgress(whole) ? whole : null
})

/** How the copying into Postgres is doing, as the last run left it. One small read. */
export async function readJournalState(
  store: DocumentStore
): Promise<Pick<Progress, "space" | "copiedTs">> {
  const { value } = await progress.load(store)
  return { space: value?.space ?? null, copiedTs: value?.copiedTs ?? null }
}

export interface FlushReport {
  status:
    | "done"
    /** Somebody already took care of this quarter of an hour. */
    | "not_due"
    /** None is connected. The documents wait until there is one. */
    | "no_database"
    /** Postgres is nearly out of space. The documents stay where they are. */
    | "database_full"
  /** Documents copied by this call, and how many still have to be. */
  copied: number
  waiting: number
  /** Documents that could not be used. They were moved to `journal-damaged/`. */
  damaged: string[]
  /** How full the database was. Null when this call did not look. */
  space: JournalSpace | null
}

/**
 * Copies the journal to Postgres. Call it every minute: it does something once
 * per quarter of an hour and otherwise costs one small read. That also keeps a
 * database that is down from being woken every minute.
 *
 * It may stop anywhere, also by throwing when the database cannot be reached.
 * What was not marked as done is copied again next time, which changes nothing.
 */
export async function flushJournal(
  store: DocumentStore,
  now: number,
  openDb: () => Promise<Db | null> = getDb,
  limitBytes: number = journalLimit()
): Promise<FlushReport> {
  const report: FlushReport = {
    status: "not_due",
    copied: 0,
    waiting: 0,
    damaged: [],
    space: null,
  }
  const window = Math.floor(now / WINDOW_MS)
  const last = await progress.load(store)
  if (last.value?.window === window) return report
  // Two functions can get here together. Only the one that writes this first goes on.
  const before: Omit<Progress, "window"> = last.value ?? {
    done: {},
    space: null,
    copiedTs: null,
  }
  let { done, space, copiedTs } = before
  let version = await progress.replace(
    store,
    { window, done, space, copiedTs },
    last.etag
  )
  if (version === null) return report

  const { documents } = await store.list(PREFIX)
  const waiting = documents.filter(({ name, etag }) => done[name] !== etag)
  // Only documents that still exist need their mark.
  done = Object.fromEntries(
    documents.flatMap(({ name, etag }) =>
      done[name] === etag ? [[name, etag]] : []
    )
  )
  report.waiting = waiting.length
  const isOld = (name: string): boolean => minuteOf(name) < now - KEEP_MS

  if (waiting.length > 0) {
    const db = await openDb()
    if (!db) {
      // Memory is the one place where keeping everything for later would end badly.
      if (store.kind === "memory")
        await store.remove(documents.map((d) => d.name).filter(isOld))
      return { ...report, status: "no_database" }
    }
    space = { usedBytes: await bytesUsed(db), limitBytes, ts: now }
    report.space = space
    if (space.usedBytes > limitBytes) {
      await progress.replace(store, { window, done, space, copiedTs }, version)
      return { ...report, status: "database_full" }
    }

    for (const batch of chunks(waiting, BATCH).slice(0, MOST_BATCHES)) {
      for (const { name, etag } of batch) {
        report.waiting -= 1
        if (await copyDocument(store, db, name)) {
          report.copied += 1
          done[name] = etag
        } else report.damaged.push(name)
      }
      if (report.waiting === 0) copiedTs = now
      version = await progress.replace(
        store,
        { window, done, space, copiedTs },
        version
      )
      // This took so long that the next run has started. It carries on from here.
      if (version === null) return { ...report, status: "done" }
    }
    await copyPayouts(store, db)
  } else
    await progress.replace(
      store,
      { window, done, space, copiedTs: now },
      version
    )
  await archive(store, Object.keys(done).filter(isOld))
  return { ...report, status: "done" }
}

/** Contracts of one event that got a prediction and no result. */
export interface Unresolved {
  eventTicker: string
  closeTs: number
  tickers: string[]
}

export interface UnresolvedPage {
  /** First to close first. */
  events: Unresolved[]
  /** Every contract that closed by then was looked at. */
  through: number
}

/** A contract gets a prediction every minute until it closes. The last one can be older when nobody was there to make more. */
const LONGEST_AHEAD_MS = 24 * 60 * MINUTE_MS
/** Many times what closes at any one moment: about a hundred contracts. */
const UNRESOLVED_AT_ONCE = 1_000

/**
 * The contracts that closed after `from` and by `to` with a prediction in Postgres
 * and no result there. Ask for a few days at most: it reads all their predictions.
 */
export async function listUnresolved(
  db: Db,
  from: number,
  to: number
): Promise<UnresolvedPage> {
  const read = (until: number) =>
    db
      .selectDistinct({
        closeTs: predictions.closeTs,
        eventTicker: predictions.eventTicker,
        ticker: predictions.ticker,
      })
      .from(predictions)
      .leftJoin(outcomes, eq(outcomes.ticker, predictions.ticker))
      .where(
        and(
          // The index is on the moment of the prediction, so this keeps the rest of the journal out of it.
          gt(predictions.ts, from - LONGEST_AHEAD_MS),
          lte(predictions.ts, until),
          gt(predictions.closeTs, from),
          lte(predictions.closeTs, until),
          isNull(outcomes.ticker)
        )
      )
      .orderBy(predictions.closeTs, predictions.eventTicker, predictions.ticker)
  let rows = await read(to).limit(UNRESOLVED_AT_ONCE)
  // The last moment of a full page can be cut in half. It comes first on the next one.
  let cut =
    rows.length === UNRESOLVED_AT_ONCE ? rows.at(-1)?.closeTs : undefined
  let through = to
  // One moment that fills the whole page would be cut on every page. It is read whole.
  if (cut !== undefined && rows[0]?.closeTs === cut) {
    through = cut
    rows = await read(cut)
    cut = undefined
  } else if (cut !== undefined) through = from
  const events = new Map<string, Unresolved>()
  for (const { closeTs, eventTicker, ticker } of rows) {
    if (closeTs === cut) break
    if (cut !== undefined) through = closeTs
    const event = events.get(eventTicker) ?? {
      eventTicker,
      closeTs,
      tickers: [],
    }
    event.tickers.push(ticker)
    events.set(eventTicker, event)
  }
  return { events: [...events.values()], through }
}

/**
 * The start of the oldest minute that is not in Postgres yet. Null when all are.
 * What was written down before it is there. One list and one read.
 */
export async function oldestUncopied(
  store: DocumentStore
): Promise<number | null> {
  const [{ value }, { documents }] = await Promise.all([
    progress.load(store),
    store.list(PREFIX),
  ])
  const minutes = documents.flatMap(({ name, etag }) => {
    const ts = value?.done[name] === etag ? NaN : minuteOf(name)
    return Number.isFinite(ts) ? [ts] : []
  })
  return minutes.length > 0 ? Math.min(...minutes) : null
}

async function bytesUsed(db: Db): Promise<number> {
  const [row] = await db
    .select({
      bytes: sql`pg_database_size(current_database())`.mapWith(Number),
    })
    .from(sql`(select 1) as one`)
  return row?.bytes ?? 0
}

/** False when the document could not be used and was moved aside. */
async function copyDocument(
  store: DocumentStore,
  db: Db,
  name: string
): Promise<boolean> {
  const found = await store.read(name)
  if (!found) return true
  const minute = parseMinute(fromJson(found.body))
  const recordedTs = minuteOf(name)
  if (minute && Number.isFinite(recordedTs)) {
    try {
      const chosen = minute.predictions.filter(isForPostgres)
      await insertMinute(db, { ...minute, predictions: chosen }, recordedTs)
      return true
    } catch (error) {
      if (!isAboutTheData(error)) throw error
    }
  }
  // One bad document must not hold up all the ones after it.
  await store.write(`journal-damaged/${name.slice(PREFIX.length)}`, found.body)
  // `journal-damaged/` is emptied after a month. What can be read is kept for good, like every other minute.
  // When that fails the document stays for the next run, and the ones after it still get their turn.
  if (minute && Number.isFinite(recordedTs))
    await archive(store, [name]).catch(() => undefined)
  else await store.remove([name])
  return false
}

/** Postgres looked at the rows and refused them: trying again would end the same way. */
const isAboutTheData = (error: unknown): boolean =>
  ["21", "22", "23", "54"].includes(sqlState(error)?.slice(0, 2) ?? "")

const BEFORE_SPOT = predictionsWithoutSpot()

/** All of it or nothing, whatever the rows are: `flushJournal` chooses them. */
export async function insertMinute(
  db: Db,
  minute: Minute,
  recordedTs: number
): Promise<void> {
  const done = await unlessMissing(
    insertInto(predictions, db, minute, recordedTs),
    "before_0018"
  )
  if (done !== "before_0018") return
  // That table has no column for the spot price, and takes no row without odds of our own.
  const taken = minute.predictions.filter(
    ({ model, blended }) => model !== null && blended !== null
  )
  const rest = { ...minute, predictions: taken }
  await insertInto(BEFORE_SPOT, db, rest, recordedTs)
}

async function insertInto(
  table: typeof predictions | typeof BEFORE_SPOT,
  db: Db,
  minute: Minute,
  recordedTs: number
): Promise<void> {
  await db.transaction(async (tx) => {
    for (const rows of chunks(minute.predictions, ROWS_AT_ONCE))
      await tx
        .insert(table as typeof predictions)
        .values(rows.map(toRow))
        .onConflictDoNothing()
    for (const rows of chunks(minute.outcomes, ROWS_AT_ONCE))
      await tx
        .insert(outcomes)
        .values(rows.map((row) => ({ ...row, recordedTs })))
        .onConflictDoUpdate({
          target: outcomes.ticker,
          set: incoming(outcomes),
          setWhere: sql`excluded.recorded_ts > ${outcomes.recordedTs}`,
        })
    for (const rows of chunks(minute.tierResults, ROWS_AT_ONCE))
      await tx
        .insert(tierResults)
        .values(rows.map((row) => ({ ...row, recordedTs })))
        .onConflictDoUpdate({
          target: [tierResults.ticker, tierResults.tier],
          set: incoming(tierResults),
          setWhere: sql`excluded.recorded_ts > ${tierResults.recordedTs}`,
        })
    for (const rows of chunks(minute.whaleOrders, ROWS_AT_ONCE))
      await tx.insert(whaleOrders).values(rows).onConflictDoNothing()
    for (const rows of chunks(minute.news, ROWS_AT_ONCE))
      await tx.insert(newsItems).values(rows).onConflictDoNothing()
  })
}

function toRow({
  id: _id,
  index,
  verdict,
  pick,
  spot,
  ...row
}: Prediction): typeof predictions.$inferInsert {
  return {
    ...row,
    minute: Math.floor(row.ts / MINUTE_MS),
    indexValue: index,
    spotPrice: spot?.price,
    spotVenue: spot?.venue,
    spotTs: spot?.ts,
    pickFinish: pick?.finish,
    pickSide: pick?.side,
    pickBuyUpTo: pick?.buyUpTo,
    pickSellFrom: pick?.sellFrom,
    pickConfidence: pick?.confidence,
    ...(verdict.kind === "trade"
      ? {
          verdict: "trade",
          side: verdict.side,
          price: verdict.price,
          maxPrice: verdict.maxPrice,
          edge: verdict.edge,
          contracts: verdict.contracts,
        }
      : { verdict: verdict.reason }),
  }
}
