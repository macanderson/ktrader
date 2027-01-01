/**
 * Saves the minute prices and the official results of Kalshi's crypto contracts,
 * day by day, before Kalshi's fast archive forgets them after about seven weeks.
 *
 * One compressed document per series and UTC day:
 * "archive/<series>/<yyyy-mm-dd>.json.gz". A day is saved once, three hours after
 * it ended, and never changed. "jobs/archive.json" remembers how far each series
 * has come. A day of price levels takes longer than a run when Kalshi refuses most
 * requests. So it is read in parts, and the parts wait under "jobs/parts/archive/" until
 * the day is whole.
 *
 * Once a day the job also tidies up after the journal.
 */
import { gunzipSync, gzipSync } from "node:zlib"

import type { MarketKind, Price, Side } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import {
  isAmount,
  isCount,
  isId,
  isMoment,
  isNumber,
  isPrice,
  isText,
  listOf,
  oneOf,
  orMissing,
  orNull,
  recordOf,
  shape,
} from "@ktrader/db/check"
import type { Check } from "@ktrader/db/check"
import {
  BITCOIN_15M,
  BITCOIN_HOURLY,
  COINS,
  UPDOWN_SERIES,
  upDownOf,
} from "@ktrader/kalshi/coins"
import type { Candle } from "@ktrader/kalshi/normalize"
import type { KalshiRest, MarketRow } from "@ktrader/kalshi/rest"
import { isListed } from "@ktrader/kalshi/tickers"

import { newestFullDay } from "./history"
import { KALSHI_LEASE, takeTurns, TurnLost } from "./lease"
import type { Turns } from "./lease"
import { sentenceOf } from "./learn"
import type { JobReport, JobTools } from "./report"
import { abortAt, problemOf, reportOf } from "./report"
import { forgetParts, partsFolder } from "./saved-bars"
import { type Caller, isSealedDay } from "./seal"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** Kalshi's quick endpoints reach back 45 to 57 days. Older days cost many times as much. */
const DAYS_BACK = 45
/** A contract that trades for a week is kept for its last day only. */
const LONGEST_KEPT_MS = DAY
/** What Kalshi answers at once: this many candles, for this many markets. */
const CANDLES_AT_ONCE = 10_000
const MARKETS_AT_ONCE = 100
/** Another day only starts with this much time left. That is enough for a part of the largest series. */
const LONGEST_STEP_MS = 120 * SECOND
/** A day of the largest series is about seventy requests, more than three minutes at the pace the jobs keep. A part is ten. */
const PART_MS = 3 * HOUR
/**
 * How long a day waits for a part that Kalshi answers without a single market, while other
 * parts of the day have some. Such an answer looks like one that is right, and a saved day is
 * never read again. Below the twelve hours after which the archive counts as late. The part of
 * the weekly maintenance waits for nothing (`hasListedHour`).
 */
const EMPTY_PART_PATIENCE_MS = 6 * HOUR
const END_MARGIN_MS = 15 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND
/** A journal minute that could not be copied is kept this long for someone to look at. */
const DAMAGED_KEPT_MS = 30 * DAY
const DAMAGED = "journal-damaged/"

/**
 * The series to keep, each once: Bitcoin's three, then for every other coin in the
 * list of coins its up-or-down series and its hourly price levels (the series that
 * also draws its index), and the 15-minute contract on which coin leads. A new row
 * in the list of coins adds its series here.
 */
export const ARCHIVE_SERIES: readonly string[] = [
  ...new Set([
    BITCOIN_15M.series,
    ...BITCOIN_HOURLY,
    ...UPDOWN_SERIES.map(({ series }) => series),
    ...COINS.map(({ chart }) => chart),
    "KXCRYPTOLEAD15M",
  ]),
]

/**
 * One minute of one market: the moment it ended, the best bid and ask for YES at
 * that moment, the lowest, highest and last trade, and the contracts traded, in
 * hundredths. Prices are in 1/10,000 of a dollar. Null where there was none.
 */
export type ArchivedMinute = [
  endTs: number,
  bid: number | null,
  ask: number | null,
  low: number | null,
  high: number | null,
  last: number | null,
  qty: number,
]

export interface ArchivedMarket {
  ticker: string
  eventTicker: string
  kind: MarketKind
  title: string
  openTs: number
  closeTs: number
  floorStrike: number | null
  capStrike: number | null
  /** Null when Kalshi never said. */
  result: Side | null
  /** What one YES contract paid where the market was settled between yes and no. Left out for every other one, as in `MarketSpec`. */
  payout?: Price
  /** The number the market settled on. */
  settledAt: number | null
  /** Whole contracts. */
  volume: number
  openInterest: number
  /** Oldest first. Minutes in which nothing changed are missing, as at Kalshi. */
  minutes: ArchivedMinute[]
}

export interface ArchiveDay {
  series: string
  /** "2026-12-27", in UTC. Holds every market that closed after its midnight and by the next. */
  day: string
  savedTs: number
  /** First to close first. */
  markets: ArchivedMarket[]
}

/** "jobs/archive.json" */
export interface ArchiveState {
  /** By series: every UTC day that ended by then is saved, or had no markets. */
  through: Record<string, number>
  /** By series: how many days are in the store. */
  days: Record<string, number>
  /** When the journal's leftovers were last cleared. */
  cleanedTs: number
  /**
   * By series: the last day that came with a part without markets, by its end, and since when
   * it waited for them. Missing where no day ever did.
   */
  waiting?: Record<string, { to: number; since: number }>
}

const isState = shape<ArchiveState>({
  through: recordOf(isMoment),
  days: recordOf(isCount),
  cleanedTs: isMoment,
  waiting: orMissing(recordOf(shape({ to: isMoment, since: isMoment }))),
})
const stateDocument = jsonDocument<ArchiveState>(
  "jobs/archive.json",
  (saved) => (isState(saved) ? saved : null)
)
const nothing = (): ArchiveState => ({ through: {}, days: {}, cleanedTs: 0 })

export const readArchiveState = async (
  store: DocumentStore
): Promise<ArchiveState> => (await stateDocument.load(store)).value ?? nothing()

const isMinute: Check<ArchivedMinute> = (value): value is ArchivedMinute => {
  if (!Array.isArray(value) || value.length !== 7) return false
  const [endTs, bid, ask, low, high, last, qty] = value as unknown[]
  return (
    isMoment(endTs) &&
    [bid, ask, low, high, last].every(orNull(isPrice)) &&
    isAmount(qty)
  )
}
const isDay = shape<ArchiveDay>({
  series: isId,
  day: isId,
  savedTs: isMoment,
  markets: listOf(
    shape<ArchivedMarket>({
      ticker: isId,
      eventTicker: isId,
      kind: oneOf<MarketKind>({
        updown: true,
        above: true,
        range: true,
        other: true,
      }),
      title: isText,
      openTs: isMoment,
      closeTs: isMoment,
      floorStrike: orNull(isNumber),
      capStrike: orNull(isNumber),
      result: orNull(oneOf<Side>({ yes: true, no: true })),
      payout: orMissing(isPrice),
      settledAt: orNull(isNumber),
      volume: isAmount,
      openInterest: isAmount,
      minutes: listOf(isMinute),
    })
  ),
})

/** The series of price levels. A day of any other one is a handful of requests. */
const IN_PARTS: ReadonlySet<string> = new Set([
  ...BITCOIN_HOURLY,
  ...COINS.map(({ chart }) => chart).filter((chart) => !upDownOf(chart)),
])

const dayStart = (ts: number): number => Math.floor(ts / DAY) * DAY
/** "2026-12-27" for the day that ends at `dayEnd`. */
const dayName = (dayEnd: number): string =>
  new Date(dayEnd - DAY).toISOString().slice(0, 10)
const nameOf = (series: string, day: string): string =>
  `archive/${series}/${day}.json.gz`
/** Where the parts of a series wait: "jobs/parts/archive/KXBTCD/<end>.json.gz" for the part until then. */
const partsKey = (series: string): string => `archive/${series}`
/** The ends of the parts that a day of the series is read in, the first one first. None when it is read at once. */
const partsOf = (series: string, dayEnd: number): number[] =>
  IN_PARTS.has(series)
    ? Array.from(
        { length: DAY / PART_MS },
        (_, i) => dayEnd - DAY + (i + 1) * PART_MS
      )
    : []

/**
 * Whether anything can close in the part that ends then. On Thursdays the weekly maintenance
 * leaves one part empty, and every series of price levels would wait `EMPTY_PART_PATIENCE_MS`
 * for it at the same time, with nothing else left to read.
 */
const hasListedHour = (series: string, partEnd: number): boolean =>
  Array.from({ length: PART_MS / HOUR }, (_, i) => partEnd - i * HOUR).some(
    (closeTs) => isListed(series, closeTs)
  )

/**
 * One day of one series. Null when it was never saved or is damaged, and also
 * while the day is sealed: see `isSealedDay`. The job saves those days without
 * anybody reading them.
 */
export async function readArchiveDay(
  store: DocumentStore,
  series: string,
  day: string,
  now: number,
  caller: Caller
): Promise<ArchiveDay | null> {
  return isSealedDay(series, day, now, caller)
    ? null
    : readDocument(store, nameOf(series, day))
}

const saveDocument = (
  store: DocumentStore,
  name: string,
  day: ArchiveDay
): Promise<string> => store.write(name, gzipSync(JSON.stringify(day)))

/** Null when it is not there or damaged. */
async function readDocument(
  store: DocumentStore,
  name: string
): Promise<ArchiveDay | null> {
  const found = await store.read(name)
  if (!found) return null
  try {
    const saved: unknown = JSON.parse(gunzipSync(found.body).toString("utf8"))
    return isDay(saved) ? saved : null
  } catch {
    return null
  }
}

export type ArchiveRest = Pick<KalshiRest, "markets" | "candles" | "cutoff">

export interface ArchiveRequest extends JobTools {
  rest: ArchiveRest
  series?: readonly string[]
}

export interface ArchiveDid {
  state: "up_to_date" | "behind" | "busy" | "no_file_storage"
  /** Days looked at, by series. */
  days: Record<string, number>
  markets: number
  /** Series that had no market on any day of this run. A name Kalshi does not know looks like this too. */
  empty: string[]
  /** Unreadable journal minutes that were removed after 30 days. */
  removed: number
  /**
   * What went wrong. A series that could not be read waits for the next run, and
   * the others go on without it: the sentence then names the series.
   */
  problem: string | null
}

export async function runArchive(
  request: ArchiveRequest
): Promise<JobReport<ArchiveDid>> {
  const { store, clock, rest, series = ARCHIVE_SERIES } = request
  const startedTs = clock.now()
  const end = request.deadline - END_MARGIN_MS
  const did: ArchiveDid = {
    state: "up_to_date",
    days: {},
    markets: 0,
    empty: [],
    removed: 0,
    problem: null,
  }
  const done = (left: string | null = null) =>
    reportOf("archive", request, startedTs, {
      did,
      left,
      failed:
        did.problem !== null && Object.keys(did.days).length === 0
          ? `Nothing was added to the archive. ${did.problem}`
          : null,
    })
  if (store.kind === "memory") {
    did.state = "no_file_storage"
    return done("The archive needs file storage. Nothing was read.")
  }

  const newest = newestFullDay(startedTs)
  const { signal, cancel } = abortAt(clock, end, request.signal)
  /** Asked anew each time: the time runs out while a day is read. */
  const isOver = (): boolean => signal.aborted
  let turns: Turns | null = null
  /** Series that could not be read in this run, each with what went wrong. */
  const failed = new Map<string, string>()
  /** Series whose oldest day lacks the markets of a part, each with that day. The next run asks again. */
  const incomplete = new Map<string, string>()
  let hasWorked = false
  try {
    let state = await readArchiveState(store)
    const isBehind = (name: string): boolean =>
      (state.through[name] ?? 0) < newest
    const cleanIsDue = startedTs - state.cleanedTs >= DAY
    if (!series.some(isBehind) && !cleanIsDue) return done()

    const held = await takeTurns({
      store,
      job: KALSHI_LEASE,
      name: "archive",
      clock,
      until: end + LEASE_MARGIN_MS,
      signal,
    })
    turns = held
    if (!held) {
      did.state = "busy"
      return done(
        "Another job is reading Kalshi's past right now. The next run tries again."
      )
    }
    // Whoever had the lease until now may have been another run of this job.
    state = await readArchiveState(store)
    const change = (make: (before: ArchiveState) => ArchiveState) =>
      updateDocument(store, stateDocument, (saved) => make(saved ?? nothing()))

    if (cleanIsDue) {
      did.removed = await removeDamaged(store, startedTs)
      await change((before) => ({ ...before, cleanedTs: startedTs }))
    }

    // Where a series begins: 45 days back, but not before what the quick endpoints still have.
    let beginning: number | null = null
    const throughOf = async (name: string): Promise<number> => {
      const known = state.through[name]
      if (known !== undefined) return known
      beginning ??= Math.max(
        dayStart(startedTs - DAYS_BACK * DAY),
        dayStart((await rest.cutoff(signal)).marketsTs) + DAY
      )
      return (state.through[name] = Math.min(beginning, newest))
    }

    const found = new Map<string, number>()
    let hasRead = false
    // The oldest day first, whichever series it belongs to: it is the next one Kalshi forgets.
    for (;;) {
      const behind: { name: string; through: number }[] = []
      for (const name of series) {
        // A series that failed stays the oldest. Left in, it would be asked again and again and nothing else would be saved.
        if (failed.has(name) || incomplete.has(name)) continue
        const through = await throughOf(name)
        if (through < newest) behind.push({ name, through })
      }
      const [next] = behind.sort((a, b) => a.through - b.through)
      if (!next) break
      const isShort = hasRead && end - clock.now() < LONGEST_STEP_MS
      if (signal.aborted || isShort) {
        did.state = "behind"
        break
      }
      hasRead = true
      const dayEnd = next.through + DAY
      const parts = partsOf(next.name, dayEnd)
      const dayOf = (markets: ArchivedMarket[]): ArchiveDay => ({
        series: next.name,
        day: dayName(dayEnd),
        savedTs: clock.now(),
        markets,
      })
      /** Null when the series could not be read. It is then left for the next run. */
      const readPeriod = async (
        from: number,
        to: number
      ): Promise<ArchiveDay | null> => {
        await held.next()
        try {
          const day = dayOf(
            await readMarkets(rest, next.name, { from, to }, signal)
          )
          if (isDay(day)) return day
          throw new Error("Kalshi sent a day that cannot be kept.")
        } catch (error) {
          // Out of time is no fault of the series.
          if (isOver()) throw error
          failed.set(next.name, sentenceOf(error))
          return null
        }
      }
      /** Null as well while a part has no markets: see `EMPTY_PART_PATIENCE_MS`. */
      const readDay = async (): Promise<ArchiveDay | null> => {
        if (parts.length === 0) return readPeriod(next.through, dayEnd)
        const markets: ArchivedMarket[] = []
        let isWhole = true
        for (const to of parts) {
          const name = `${partsFolder(partsKey(next.name))}${to}.json.gz`
          let part = await readDocument(store, name)
          if (!part || part.markets.length === 0) {
            part = await readPeriod(to - PART_MS, to)
            if (!part) return null
            if (part.markets.length > 0) await saveDocument(store, name, part)
            else if (hasListedHour(next.name, to)) isWhole = false
          }
          markets.push(...part.markets)
        }
        // A series without a market on the whole day was not listed yet.
        if (isWhole || markets.length === 0) return dayOf(markets)
        const known = state.waiting?.[next.name]
        if (known?.to !== dayEnd) {
          const waits = { [next.name]: { to: dayEnd, since: clock.now() } }
          await change((before) => ({
            ...before,
            waiting: { ...before.waiting, ...waits },
          }))
        } else if (clock.now() - known.since >= EMPTY_PART_PATIENCE_MS)
          return dayOf(markets)
        incomplete.set(next.name, dayName(dayEnd))
        return null
      }
      const day = await readDay()
      if (!day) continue
      const { markets } = day
      hasWorked = true
      if (markets.length > 0)
        await saveDocument(store, nameOf(next.name, day.day), day)
      await change((before) => ({
        ...before,
        through: {
          ...before.through,
          [next.name]: Math.max(dayEnd, before.through[next.name] ?? 0),
        },
        days: {
          ...before.days,
          [next.name]:
            (before.days[next.name] ?? 0) +
            // A day done again after a crash is in the store once.
            (markets.length > 0 && (before.through[next.name] ?? 0) < dayEnd
              ? 1
              : 0),
        },
      }))
      if (parts.length > 0)
        await forgetParts(store, partsKey(next.name), dayEnd)
      state.through[next.name] = dayEnd
      did.days[next.name] = (did.days[next.name] ?? 0) + 1
      did.markets += markets.length
      found.set(next.name, (found.get(next.name) ?? 0) + markets.length)
    }
    did.empty = [...found].flatMap(([name, count]) =>
      count === 0 ? [name] : []
    )
  } catch (error) {
    did.state = "behind"
    if (!signal.aborted && !(error instanceof TurnLost))
      did.problem = sentenceOf(error)
  } finally {
    cancel()
    await turns?.release().catch(() => undefined)
  }
  if (failed.size > 0) {
    did.state = "behind"
    // What ended the whole run says more than what one series lacked.
    did.problem ??= problemOf(failed, hasWorked)
  }
  if (incomplete.size > 0) did.state = "behind"
  const waits = [...incomplete].map(
    ([name, day]) =>
      `Kalshi sent no markets of ${name} for a part of ${day}, so that day waits.`
  )
  return done(
    did.state === "behind"
      ? [
          "There are finished days left to save.",
          ...waits,
          "The next run carries on.",
        ].join(" ")
      : null
  )
}

/** Every market of a series that closed after `from` and by `to`, first to close first, with its minutes. */
async function readMarkets(
  rest: ArchiveRest,
  series: string,
  { from, to }: { from: number; to: number },
  signal: AbortSignal
): Promise<ArchivedMarket[]> {
  const rows = await rest.markets(
    { seriesTicker: series, closesFrom: from + 1, closesTo: to },
    signal
  )
  rows.sort(
    (a, b) =>
      a.spec.closeTs - b.spec.closeTs ||
      (a.spec.ticker < b.spec.ticker ? -1 : 1)
  )
  // Asked for together, so that one that Kalshi keeps refusing holds up none of the others.
  // They still go out one by one, at the pace of the budget. When one fails nobody wants the
  // rest any more, and whoever reads next must not stand in line behind it.
  const givenUp = new AbortController()
  const wanted = AbortSignal.any([signal, givenUp.signal])
  const answers = await Promise.all(
    batches(rows).map((batch) =>
      rest.candles(
        batch.rows.map(({ spec }) => spec.ticker),
        { fromTs: batch.fromTs, toTs: batch.toTs, minutes: 1 },
        wanted
      )
    )
  ).catch((error: unknown) => {
    givenUp.abort(error)
    throw error
  })
  const candles = new Map(answers.flatMap((answer) => [...answer]))
  return rows.map((row) => archived(row, candles.get(row.spec.ticker) ?? []))
}

/** From when a market's minutes are kept. */
const keptFrom = ({ spec }: MarketRow): number =>
  Math.max(spec.openTs, spec.closeTs - LONGEST_KEPT_MS)

interface Batch {
  rows: MarketRow[]
  fromTs: number
  toTs: number
}

/** Markets that are asked for together: as many as fit into one answer. */
function batches(rows: readonly MarketRow[]): Batch[] {
  const found: Batch[] = []
  for (const row of rows) {
    const last = found.at(-1)
    const fromTs = Math.min(last?.fromTs ?? Infinity, keptFrom(row))
    const toTs = Math.max(last?.toTs ?? -Infinity, row.spec.closeTs)
    const candles =
      ((last?.rows.length ?? 0) + 1) * (Math.ceil((toTs - fromTs) / MINUTE) + 1)
    if (
      last &&
      last.rows.length < MARKETS_AT_ONCE &&
      candles <= CANDLES_AT_ONCE
    ) {
      last.rows.push(row)
      last.fromTs = fromTs
      last.toTs = toTs
    } else
      found.push({ rows: [row], fromTs: keptFrom(row), toTs: row.spec.closeTs })
  }
  return found
}

function archived(row: MarketRow, candles: readonly Candle[]): ArchivedMarket {
  const { spec } = row
  const from = keptFrom(row)
  return {
    ticker: spec.ticker,
    eventTicker: spec.eventTicker,
    kind: spec.kind,
    title: spec.title,
    openTs: spec.openTs,
    closeTs: spec.closeTs,
    floorStrike: spec.floorStrike,
    capStrike: spec.capStrike,
    result: spec.result,
    ...(spec.payout !== undefined && { payout: spec.payout }),
    settledAt: spec.settledAt,
    volume: row.volume / CONTRACT,
    openInterest: row.openInterest / CONTRACT,
    minutes: candles
      .filter(({ endTs }) => endTs > from && endTs <= spec.closeTs)
      .map(({ endTs, bid, ask, price, qty }) => [
        endTs,
        bid?.close ?? null,
        ask?.close ?? null,
        price?.low ?? null,
        price?.high ?? null,
        price?.close ?? null,
        qty,
      ]),
  }
}

/** Journal minutes that could not be copied are set aside for a person to look at. After a month they go. */
async function removeDamaged(
  store: DocumentStore,
  now: number
): Promise<number> {
  const old: string[] = []
  let next: string | null = null
  do {
    const page = await store.list(DAMAGED, next)
    for (const { name } of page.documents) {
      // "journal-damaged/2026-12-28/13-05.json"
      const day = Date.parse(name.slice(DAMAGED.length, DAMAGED.length + 10))
      if (Number.isFinite(day) && now - day > DAMAGED_KEPT_MS + DAY)
        old.push(name)
    }
    next = page.next
  } while (next !== null)
  await store.remove(old)
  return old.length
}
