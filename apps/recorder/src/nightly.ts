/**
 * The nightly check. For one day (UTC) it fetches what Kalshi publishes about
 * every contract, the minute prices and the official results, saves that next
 * to the day's files and compares it with what was recorded: missing hours,
 * gaps, trades that do not add up and markets only one side knows.
 *
 * The answer is one line: complete, or what is missing. The line holds names,
 * hours and counts. Never a price, never a ticker, never a key.
 *
 * Only the manifests are read, which hold counts. The recorded hours themselves
 * stay sealed.
 */
import { mkdir, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { promisify } from "node:util"
import { gzip } from "node:zlib"

import type { KalshiRest } from "@ktrader/kalshi/rest"
import { optional, readQty, readText, readTime } from "@ktrader/kalshi/wire"
import type { Row } from "@ktrader/kalshi/wire"

import type { FileEntry, Manifest } from "./archive"
import {
  horizonOf,
  INDEX_STREAM,
  isLadder,
  maintenanceBetween,
  needsIndex,
  recordedFrom,
  rests,
  SPOT_STREAM,
} from "./families"
import { LEAD } from "./following"
import {
  DAY,
  dayAt,
  dayStart,
  HOUR,
  hoursOf,
  hourStart,
  MINUTE,
  nightlyName,
  REPORT,
  SECOND,
} from "./format"
import type { GapCause } from "./format"
import { reasonOf, sentence } from "./log"
import type { Log } from "./log"
import { syncFile } from "./stores"

const pack = promisify(gzip)

/** A family that had no market for this long does not rest: its name is wrong, or Kalshi ended it. */
const LONGEST_REST = 8 * DAY
/** Minute prices are asked for in pieces this long, so that many markets fit into one request. */
const PIECE = 2 * HOUR
/** The index may miss this many seconds of a day before it is worth a word. */
const INDEX_SLACK = 30
/** An exchange that sent nothing for this long was not recorded. */
const SPOT_QUIET = 5 * MINUTE
/** After Kalshi's maintenance it may take this long until the data is whole again. */
const RECONNECT = 5 * MINUTE

export interface NightlyOptions {
  /** The day to check, "2026-12-27" (UTC). */
  day: string
  /** The contract families that are recorded. */
  families: readonly string[]
  /** Families whose minute prices and results are saved without being recorded live. */
  extraFamilies?: readonly string[]
  coins: readonly string[]
  /** "kraken:BTC" and so on: every exchange and coin whose prices are recorded. */
  spot: readonly string[]
  rest: Pick<KalshiRest, "list" | "candles" | "trades">
  /** A day's manifest. Null when nothing was stored for it. */
  manifest: (day: string) => Promise<Manifest | null>
  /** The folder that mirrors the stores. What was fetched is written there. */
  dir: string
  /** Hands a file in that folder to the archive, to be copied like an hour. */
  save: (name: string) => Promise<void>
  hasSecondCopy: boolean
  now: () => number
  log: Log
  /** Markets whose trades are fetched one by one when their volume does not match. */
  maxTradeChecks?: number
  signal?: AbortSignal
}

export interface Finding {
  /** A family, INDEX, SPOT or COPIES. */
  stream: string
  kind:
    | "hours"
    | "gaps"
    | "markets"
    | "trades"
    | "results"
    | "index"
    | "spot"
    | "copies"
    | "fetch"
  /** For the line. No ticker and no price. */
  text: string
  /** How long it lasted, when `text` says so with `span`. */
  ms?: number
  /** For the report: the markets or hours it is about. */
  details?: string[]
}

/** What the line can say of one stream, or of the whole day when no stream is named. */
type Said = Pick<Finding, "text" | "ms"> & { stream?: string }

export interface NightlyReport {
  day: string
  checkedTs: number
  complete: boolean
  /** The one line for the owner. */
  line: string
  findings: Finding[]
  /** What is unusual but expected, such as Kalshi's weekly maintenance. */
  notes: string[]
  /** Files and lines counted for the day. */
  files: number
  lines: number
}

interface Official {
  ticker: string
  openTs: number | null
  closeTs: number | null
  result: string | null
  /** False when Kalshi says that nobody ever traded it. */
  traded: boolean
}

/** A market that was recorded on the day, or should have been. */
interface OfDay extends Official {
  /** The recording has every trade of the day from here on. */
  wholeTs: number
  /**
   * And none from before this. Earlier than `wholeTs` only for a contract that
   * traded already when it was followed (`recordedFrom`): how many trades of
   * `LEAD` were recorded depends on the second at which the recorder began.
   */
  sinceTs: number
}

/** What Kalshi has of a market, from `wholeTs` and from `sinceTs` on. The recording lies in between. */
interface Bounds {
  least: number
  most: number
}

/** How far a recorded number is from what Kalshi has: above zero when too little was recorded. */
const missingOf = (recorded: number, { least, most }: Bounds): number =>
  recorded < least ? least - recorded : Math.min(0, most - recorded)

function officialFrom(row: Row): Official | null {
  const time = (field: string): number | null => {
    try {
      return optional(readTime, row, field)
    } catch {
      return null
    }
  }
  const ticker = row.ticker
  if (typeof ticker !== "string" || ticker === "") return null
  const result = optional(readText, row, "result")
  return {
    ticker,
    openTs: time("open_time"),
    closeTs: time("close_time"),
    result: result === "yes" || result === "no" ? result : null,
    traded: optional(readQty, row, "volume_fp") !== 0,
  }
}

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`

/** "95 s", "14 min", "2 h 3 min". */
export function span(ms: number): string {
  const seconds = Math.round(ms / SECOND)
  if (seconds < 120) return `${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 120) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}

/** "03", "03 and 04", "03, 04 and 3 more". Who calls it puts what is left out into the report. */
function listOf(items: readonly string[], most = 3): string {
  if (items.length <= 1) return items.join("")
  if (items.length > most)
    return `${items.slice(0, most - 1).join(", ")} and ${items.length - most + 1} more`
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`
}

export async function runNightly(
  options: NightlyOptions
): Promise<NightlyReport> {
  const { day, families, coins, now, log } = options
  const [from, to] = [dayStart(day), dayStart(day) + DAY]
  const today = await options.manifest(day)
  // A trade or a result of the last seconds of a day arrives in the first file of the next one.
  const tomorrow = await options.manifest(dayAt(to))
  const hours = (today?.files ?? []).filter(isHour)
  const late = (tomorrow?.files ?? []).filter(isHour)
  const findings: Finding[] = []
  const expected: Said[] = []
  const resting: string[] = []

  const streams = [...families, INDEX_STREAM, SPOT_STREAM]
  for (const stream of streams) {
    const mine = hours.filter((entry) => entry.stream === stream)
    findings.push(...hourFindings(stream, day, mine))
    const { finding, note } = gapFindings(
      stream,
      stream === INDEX_STREAM ? mine.map(withoutAddedCoins) : mine,
      from,
      to
    )
    if (finding) findings.push(finding)
    if (note) expected.push(note)
  }

  for (const family of families) {
    const mine = [...hours, ...late].filter((entry) => entry.stream === family)
    try {
      const checked = await checkFamily(options, family, mine)
      findings.push(...checked.findings)
      if (checked.rested) resting.push(family)
    } catch (error) {
      options.signal?.throwIfAborted()
      findings.push({
        stream: family,
        kind: "fetch",
        text: "Kalshi could not be asked, so its trades and markets are unchecked",
        details: [sentence(reasonOf(error))],
      })
      log(
        "warn",
        `The nightly check could not read ${family} from Kalshi: ${sentence(reasonOf(error))}`
      )
    }
  }
  // All of them: this is the only place that says so of a family that Kalshi has ended.
  if (resting.length > 0)
    expected.push({
      text: `no market all day in ${listOf(resting, resting.length)}`,
    })
  for (const family of options.extraFamilies ?? [])
    await fetchFamily(options, family).catch((error: unknown) => {
      options.signal?.throwIfAborted()
      log(
        "warn",
        `The nightly check could not save ${family}: ${sentence(reasonOf(error))}`
      )
    })

  const index = indexFindings(hours, coins)
  findings.push(...index.findings)
  if (index.note) expected.push(index.note)
  findings.push(...spotFindings(hours, options.spot))
  findings.push(...copyFindings(hours, options.hasSecondCopy))

  const report: NightlyReport = {
    day,
    checkedTs: now(),
    complete: findings.length === 0,
    line: "",
    findings,
    notes: expected.map(wordsOf),
    files: hours.length,
    lines: hours.reduce((sum, { stats }) => sum + (stats?.lines ?? 0), 0),
  }
  report.line = lineOf(report, expected, families, options.hasSecondCopy)
  const name = nightlyName(day, REPORT)
  await writeAtomic(join(options.dir, name), JSON.stringify(report, null, 2))
  await options.save(name)
  return report
}

const isHour = (entry: FileEntry): boolean => entry.kind === "hour"

function hourFindings(
  stream: string,
  day: string,
  entries: readonly FileEntry[]
): Finding[] {
  const found = new Map(entries.map((entry) => [entry.hour, entry]))
  const clock = (hour: string): string => hour.slice(11)
  const missing = hoursOf(day).filter((hour) => !found.has(hour))
  const short = hoursOf(day).filter(
    (hour) => found.get(hour)?.stats?.ended === false
  )
  const findings: Finding[] = []
  if (missing.length === 24)
    findings.push({ stream, kind: "hours", text: "nothing was recorded" })
  else if (missing.length > 0)
    findings.push({
      stream,
      kind: "hours",
      text: `${missing.length === 1 ? "hour" : "hours"} ${listOf(missing.map(clock))} not recorded`,
      details: missing,
    })
  if (short.length > 0)
    findings.push({
      stream,
      kind: "hours",
      text: `${short.length === 1 ? "hour" : "hours"} ${listOf(short.map(clock))} ${short.length === 1 ? "stops" : "stop"} short`,
      details: short,
    })
  return findings
}

interface Span {
  start: number
  end: number
}

/** What is left of a span outside the others. */
const outside = (span: Span, others: readonly Span[]): Span[] =>
  others.reduce<Span[]>(
    (left, other) =>
      left.flatMap((piece) => {
        if (other.end <= piece.start || other.start >= piece.end)
          // A moment without length is inside when the other span holds it.
          return piece.start === piece.end &&
            other.start <= piece.start &&
            other.end >= piece.end
            ? []
            : [piece]
        return [
          { start: piece.start, end: other.start },
          { start: other.end, end: piece.end },
        ].filter(({ start, end }) => end > start)
      }),
    [span]
  )

/**
 * The time a stream was not whole, cut to the day. A gap that several files
 * repeat counts once, and gaps that overlap count as one stretch. What was lost
 * during Kalshi's weekly maintenance is expected, whatever else went wrong then:
 * a gap with another cause counts only for the time outside it. A maintenance gap
 * lasts until the data is whole again, which can be hours after Kalshi came back,
 * so it excuses other gaps only while the maintenance itself lasts. What it lasts
 * longer is lost too, but for the few minutes it takes to connect again.
 */
export function gapFindings(
  stream: string,
  entries: readonly Pick<FileEntry, "hour" | "stats">[],
  from: number,
  to: number
): { finding: Finding | null; note: Said | null } {
  interface Stretch {
    cause: GapCause
    /** Undefined when the gap covers the whole stream. */
    scope: string | undefined
    fromTs: number
    toTs: number | null
    lastHourEnd: number
  }
  const gaps = new Map<string, Stretch>()
  const over: Stretch[] = []
  for (const entry of entries) {
    const hourEnd = hourStart(entry.hour ?? "") + HOUR
    for (const gap of entry.stats?.gaps ?? []) {
      let known = gaps.get(gap.id)
      if (known && known.toTs !== null) {
        // It had ended, so this is another one: the first gap of every hour
        // without an hour before it has the same id.
        over.push(known)
        known = undefined
      }
      gaps.set(gap.id, {
        cause: gap.cause,
        scope: gap.scope,
        fromTs: known?.fromTs ?? gap.fromTs ?? gap.seenTs,
        toTs: gap.toTs,
        lastHourEnd: Math.max(hourEnd, known?.lastHourEnd ?? 0),
      })
    }
  }
  const stretches = [...over, ...gaps.values()]
    // A gap that was still open when its last file ended lasted at least until then.
    .map(({ cause, scope, fromTs, toTs, lastHourEnd }) => ({
      cause,
      scope,
      start: Math.max(from, fromTs),
      end: Math.min(to, toTs ?? lastHourEnd),
      fromTs,
    }))
    .filter(({ start, end }) => end > start || (start >= from && start < to))
  const maintenance = stretches
    .filter(({ cause }) => cause === "maintenance")
    .map((gap) => {
      // Looked for from when the gap began, which can be the day before.
      const ends = maintenanceBetween(gap.fromTs - 3 * HOUR, gap.end)
        .filter((window) => window.end > gap.fromTs)
        .map((window) => window.end)
      const backTs = Math.max(gap.start, ...ends)
      const isLate = ends.length > 0 && gap.end - backTs > RECONNECT
      return { ...gap, backTs: isLate ? backTs : gap.end }
    })
  const windows = maintenanceBetween(from, to)
  const excused = maintenance.flatMap(({ scope, ...gap }) =>
    windows.flatMap((window) => {
      const start = Math.max(gap.start, window.start)
      const end = Math.min(gap.end, window.end)
      return end >= start ? [{ scope, start, end }] : []
    })
  )
  const sum = (parts: readonly (Span & { cause: string })[]) => {
    let [count, ms, reach] = [0, 0, -Infinity]
    for (const { start, end } of parts.toSorted((a, b) => a.start - b.start)) {
      if (start > reach) count += 1
      ms += Math.max(0, end - Math.max(start, reach))
      reach = Math.max(reach, end)
    }
    return { count, ms, causes: [...new Set(parts.map(({ cause }) => cause))] }
  }
  const others = stretches
    .filter(({ cause }) => cause !== "maintenance")
    .flatMap(({ cause, scope, start, end }) =>
      outside(
        { start, end },
        // Maintenance of one part of the stream excuses nothing in the others.
        excused.filter((one) => one.scope === undefined || one.scope === scope)
      ).map((piece) => ({ ...piece, cause }))
    )
  const late = maintenance
    .filter(({ backTs, end }) => backTs < end)
    .flatMap(({ backTs, end }) => outside({ start: backTs, end }, others))
    .filter(({ start, end }) => end - start > RECONNECT)
    .map((piece) => ({ ...piece, cause: "after maintenance" }))
  const lost = sum([...others, ...late])
  const planned = sum(
    maintenance
      .map(({ start, backTs, cause }) => ({ start, end: backTs, cause }))
      .filter(({ start, end }, i) => end > start || maintenance[i]?.end === end)
  )
  return {
    finding:
      lost.count === 0
        ? null
        : {
            stream,
            kind: "gaps",
            text: `${plural(lost.count, "gap")}, ${span(lost.ms)} (${lost.causes.join(", ")})`,
            ms: lost.ms,
          },
    note:
      planned.count === 0
        ? null
        : {
            stream,
            text: `${span(planned.ms)} of Kalshi's weekly maintenance`,
            ms: planned.ms,
          },
  }
}

/** Fetches a family's markets and minute prices and saves them next to the day's files. */
async function fetchFamily(
  options: NightlyOptions,
  family: string
): Promise<{
  /** Every market Kalshi lists that could have traded on the day. */
  listed: Official[]
  /** Those that were to be recorded at some moment of the day. */
  active: OfDay[]
  /** Contracts traded on the day by market, in hundredths, from the minute prices. */
  volume: Map<string, Bounds>
}> {
  const { day, rest, signal } = options
  const [from, to] = [dayStart(day), dayStart(day) + DAY]
  const rows = await rest.list("/markets", "markets", {
    query: {
      series_ticker: family,
      limit: 1_000,
      min_close_ts: Math.floor(from / SECOND),
      max_close_ts: Math.ceil((to + horizonOf(family)) / SECOND),
    },
    signal,
  })
  await store(options, `${family}.markets.json.gz`, JSON.stringify(rows))
  const listed = rows.flatMap((row) => officialFrom(row) ?? [])
  const active = listed.flatMap((market): OfDay[] => {
    const { openTs, closeTs } = market
    const startTs = recordedFrom(family, openTs, closeTs)
    if (startTs !== null && startTs >= to) return []
    if (closeTs !== null && closeTs <= from) return []
    // Before a contract opened nobody traded it, so all of the day counts.
    if (startTs === null || startTs === openTs)
      return [{ ...market, wholeTs: from, sinceTs: from }]
    const sinceTs = Math.max(from, startTs - LEAD)
    return [{ ...market, wholeTs: Math.max(from, startTs), sinceTs }]
  })

  // Markets that lived inside the same two hours share one request, and so do those
  // of which the same last hour was recorded.
  const groups = new Map<string, Span & { markets: OfDay[] }>()
  for (const market of active) {
    // Thousands of a day's contracts in a ladder never trade, and asking about them takes most of the night.
    if (!market.traded && isLadder(family)) continue
    const asked = askedOf(market, from, to)
    const key = `${asked.start} ${asked.end}`
    const group = groups.get(key) ?? { ...asked, markets: [] }
    group.markets.push(market)
    groups.set(key, group)
  }
  const volume = new Map<string, Bounds>()
  const lines: string[] = []
  for (const { start, end, markets } of [...groups.values()].sort(
    (a, b) => a.start - b.start || b.end - a.end
  )) {
    const candles = await rest.candles(
      markets.map(({ ticker }) => ticker),
      { fromTs: start, toTs: end, minutes: 1 },
      signal
    )
    for (const { ticker, wholeTs, sinceTs } of markets) {
      const minutes = candles.get(ticker) ?? []
      lines.push(JSON.stringify({ ticker, candles: minutes }))
      const after = (ts: number): number =>
        minutes
          .filter(({ endTs }) => endTs > ts && endTs <= to)
          .reduce((sum, { qty }) => sum + qty, 0)
      volume.set(ticker, { least: after(wholeTs), most: after(sinceTs) })
    }
  }
  await store(options, `${family}.candles.ndjson.gz`, lines.join("\n"))
  return { listed, active, volume }
}

/** The part of the day for which a market's minute prices are asked for. */
function askedOf(market: OfDay, from: number, to: number): Span {
  const end = Math.min(to, market.closeTs ?? to)
  if (market.wholeTs > from) return { start: market.sinceTs, end }
  const start = Math.max(from, market.openTs ?? from)
  const piece = from + Math.floor((start - from) / PIECE) * PIECE
  return end <= piece + PIECE
    ? { start: piece, end: Math.min(to, piece + PIECE) }
    : { start: from, end: to }
}

/** Whether Kalshi listed any market of a family in the days before this one. */
async function tradedBefore(
  { day, rest, signal }: NightlyOptions,
  family: string
): Promise<boolean> {
  const from = dayStart(day)
  const rows = await rest.list("/markets", "markets", {
    query: {
      series_ticker: family,
      limit: 1,
      min_close_ts: Math.floor((from - LONGEST_REST) / SECOND),
      max_close_ts: Math.floor(from / SECOND),
    },
    // One is enough. A ladder has ten thousands.
    max: 1,
    signal,
  })
  return rows.length > 0
}

async function checkFamily(
  options: NightlyOptions,
  family: string,
  entries: readonly FileEntry[]
): Promise<{
  findings: Finding[]
  /** No market was open on the day, as at a weekend or on a holiday. */
  rested: boolean
}> {
  const { day, rest, signal, maxTradeChecks = 100 } = options
  const to = dayStart(day) + DAY
  const { listed, active, volume } = await fetchFamily(options, family)
  const findings: Finding[] = []
  const ofDay = entries.filter(
    (entry) => entry.hour !== undefined && hourStart(entry.hour) < to
  )

  const isKnown =
    listed.length > 0 ||
    (rests(family) && (await tradedBefore(options, family)))
  if (!isKnown)
    findings.push({
      stream: family,
      kind: "markets",
      text: "Kalshi lists no contracts of this family (check its name)",
    })
  const known = new Set(listed.map(({ ticker }) => ticker))
  const recorded = new Set(ofDay.flatMap((entry) => entry.stats?.markets ?? []))
  const unrecorded = active.filter(({ ticker }) => !recorded.has(ticker))
  const unlisted = [...recorded].filter((ticker) => !known.has(ticker))
  if (unrecorded.length > 0)
    findings.push({
      stream: family,
      kind: "markets",
      text: `${plural(unrecorded.length, "market")} never recorded`,
      details: unrecorded.map(({ ticker }) => ticker),
    })
  if (unlisted.length > 0)
    findings.push({
      stream: family,
      kind: "markets",
      text: `${plural(unlisted.length, "market")} recorded that Kalshi does not list`,
      details: unlisted,
    })

  // Trades are counted by the day Kalshi stamped, wherever the file is they arrived in.
  const traded = new Map<string, [count: number, qty: number]>()
  const results = new Map<string, string>()
  for (const entry of entries) {
    for (const [ticker, byDay] of Object.entries(entry.stats?.trades ?? {})) {
      const [count, qty] = byDay[day] ?? [0, 0]
      const sum = traded.get(ticker) ?? [0, 0]
      traded.set(ticker, [sum[0] + count, sum[1] + qty])
    }
    for (const [ticker, result] of Object.entries(entry.stats?.results ?? {}))
      results.set(ticker, result)
  }

  const suspects = active
    .map((market) => {
      const bounds = volume.get(market.ticker) ?? { least: 0, most: 0 }
      const qty = traded.get(market.ticker)?.[1] ?? 0
      return { market, off: Math.abs(missingOf(qty, bounds)) }
    })
    .filter(({ off }) => off > 0)
    .sort((a, b) => b.off - a.off)
    .map(({ market }) => market)
  // The minute prices only say that something differs. The list of trades says what.
  const differing: string[] = []
  const fetched: string[] = []
  let fewer = 0
  for (const { ticker, wholeTs, sinceTs } of suspects.slice(
    0,
    maxTradeChecks
  )) {
    const official = (
      await rest.trades(ticker, { fromTs: sinceTs, toTs: to }, signal)
    ).filter(({ ts }) => ts >= sinceTs && ts < to)
    fetched.push(JSON.stringify({ ticker, trades: official }))
    const [count, qty] = traded.get(ticker) ?? [0, 0]
    const whole = official.filter(({ ts }) => ts >= wholeTs)
    const missing = missingOf(count, {
      least: whole.length,
      most: official.length,
    })
    const qtyOf = (prints: typeof official): number =>
      prints.reduce((sum, print) => sum + print.qty, 0)
    const off = missingOf(qty, { least: qtyOf(whole), most: qtyOf(official) })
    if (missing === 0 && off === 0) continue
    differing.push(ticker)
    fewer += missing
  }
  if (fetched.length > 0)
    await store(options, `${family}.trades.ndjson.gz`, fetched.join("\n"))
  if (differing.length > 0)
    findings.push({
      stream: family,
      kind: "trades",
      text: `trades differ in ${plural(differing.length, "market")} (${
        fewer >= 0
          ? `${plural(fewer, "trade")} fewer recorded than Kalshi lists`
          : `${plural(-fewer, "trade")} more recorded than Kalshi lists`
      })`,
      details: differing,
    })
  if (suspects.length > maxTradeChecks)
    findings.push({
      stream: family,
      kind: "trades",
      text: `volume differs in ${plural(suspects.length - maxTradeChecks, "more market")} that were not checked trade by trade`,
      details: suspects.slice(maxTradeChecks).map(({ ticker }) => ticker),
    })

  const wrong = listed.filter(
    ({ ticker, result }) =>
      result !== null && results.has(ticker) && results.get(ticker) !== result
  )
  if (wrong.length > 0)
    findings.push({
      stream: family,
      kind: "results",
      text: `${plural(wrong.length, "recorded result")} differ from the official one`,
      details: wrong.map(({ ticker }) => ticker),
    })
  return {
    findings,
    rested: rests(family) && isKnown && active.length === 0,
  }
}

/**
 * An hour of the index without the gaps of the coins outside `COINS`. Gaps that
 * overlap count as one, so an index that Kalshi never sends, which is one gap all
 * day, would hide every gap of the others. `indexFindings` says what those coins lack.
 */
const withoutAddedCoins = (entry: FileEntry): FileEntry =>
  entry.stats
    ? {
        ...entry,
        stats: {
          ...entry.stats,
          gaps: entry.stats.gaps.filter(
            ({ scope }) => scope === undefined || needsIndex(scope)
          ),
        },
      }
    : entry

/**
 * How much of each coin's index is there. One of a coin outside `COINS` that never
 * came is expected. One that came for a part of the day was lost for the rest.
 */
function indexFindings(
  hours: readonly FileEntry[],
  coins: readonly string[]
): { findings: Finding[]; note: Said | null } {
  const mine = hours.filter((entry) => entry.stream === INDEX_STREAM)
  if (mine.length === 0) return { findings: [], note: null }
  const seconds = (coin: string): number =>
    mine.reduce((sum, entry) => sum + (entry.stats?.indexSeconds[coin] ?? 0), 0)
  const whole = DAY / SECOND
  const none = coins.filter((coin) => seconds(coin) === 0)
  const missing = none.filter(needsIndex)
  const unsent = none.filter((coin) => !needsIndex(coin))
  const some = coins.filter(
    (coin) => seconds(coin) > 0 && seconds(coin) < whole - INDEX_SLACK
  )
  const findings: Finding[] = []
  if (missing.length > 0)
    findings.push({
      stream: INDEX_STREAM,
      kind: "index",
      text: `no official index for ${listOf(missing, 4)}`,
      details: missing,
    })
  if (some.length > 0) {
    const all = some.map(
      (coin) =>
        `${coin} has ${Math.floor((seconds(coin) / whole) * 1000) / 10}%`
    )
    findings.push({
      stream: INDEX_STREAM,
      kind: "index",
      text: `${listOf(all, 4)} of the day's seconds`,
      details: all,
    })
  }
  return {
    findings,
    note:
      unsent.length === 0
        ? null
        : {
            stream: INDEX_STREAM,
            text: `no official index for ${listOf(unsent, unsent.length)}`,
          },
  }
}

function spotFindings(
  hours: readonly FileEntry[],
  keys: readonly string[]
): Finding[] {
  const mine = hours.filter((entry) => entry.stream === SPOT_STREAM)
  if (mine.length === 0) return []
  const words = (key: string): string => key.replace(":", " ")
  const quiet = (key: string): number =>
    Math.max(
      ...mine.map((entry) =>
        entry.stats?.spot[key]
          ? entry.stats.spot[key].longestQuietMs
          : // An hour without a single line was quiet from start to end.
            HOUR
      )
    )
  const lines = (key: string): number =>
    mine.reduce((sum, entry) => sum + (entry.stats?.spot[key]?.lines ?? 0), 0)
  const none = keys.filter((key) => lines(key) === 0)
  const slow = keys.filter((key) => lines(key) > 0 && quiet(key) > SPOT_QUIET)
  const findings: Finding[] = []
  if (none.length > 0)
    findings.push({
      stream: SPOT_STREAM,
      kind: "spot",
      text: `no prices from ${listOf(none.map(words), 4)}`,
      details: none.map(words),
    })
  if (slow.length > 0) {
    const all = slow.map(
      (key) => `${words(key)} was quiet for ${span(quiet(key))}`
    )
    findings.push({
      stream: SPOT_STREAM,
      kind: "spot",
      text: listOf(all, 4),
      details: all,
    })
  }
  return findings
}

/**
 * Hours of the day that are not yet where they belong. What this check itself
 * just saved is on its way and does not count. Without a second copy the line
 * says "one copy each" instead.
 */
function copyFindings(
  hours: readonly FileEntry[],
  hasSecondCopy: boolean
): Finding[] {
  const findings: Finding[] = []
  const add = (text: string): void => {
    findings.push({ stream: "COPIES", kind: "copies", text })
  }
  const first = hours.filter((entry) => !entry.copies.primary)
  const second = hours.filter((entry) => !entry.copies.second)
  if (first.length > 0)
    add(`${plural(first.length, "file")} not yet in the primary store`)
  if (hasSecondCopy && second.length > 0)
    add(`${plural(second.length, "file")} not yet in the second copy`)
  return findings
}

/** The longest line that is still short enough for a phone. `MORE` comes on top. */
const LONGEST_LINE = 900
const MORE = " … and more: see the report next to the day's files."

const wordsOf = ({ stream, text }: Said): string =>
  stream === undefined ? text : `${stream}: ${text}`

/** One part for each stream, in the order of the streams, whatever order the checks ran in. */
function byStream(
  findings: readonly Said[],
  streams: readonly string[]
): string[] {
  const texts = new Map<string, string[]>(streams.map((stream) => [stream, []]))
  for (const { stream = "", text } of findings)
    texts.set(stream, [...(texts.get(stream) ?? []), text])
  return [...texts].flatMap(([stream, all]) =>
    all.length === 0 ? [] : wordsOf({ stream, text: all.join("; ") })
  )
}

/**
 * What is said of many families, once: "all 35 families: 1 gap, up to 3 min
 * (restart)". A restart or a lost connection leaves a gap in every family, not of
 * the same length in each, because their lists are read one after another. What
 * is said of the first families comes first.
 */
function shared(said: readonly Said[], families: readonly string[]): string[] {
  const alike = new Map<string, Said[]>()
  for (const one of said.toSorted(
    (a, b) =>
      families.indexOf(a.stream ?? "") - families.indexOf(b.stream ?? "")
  )) {
    const key =
      one.ms === undefined ? one.text : one.text.replace(span(one.ms), "")
    alike.set(key, [...(alike.get(key) ?? []), one])
  }
  return [...alike.values()].map((group) => {
    const names = group.flatMap(({ stream }) => stream ?? [])
    const longest = group.reduce((a, b) => ((b.ms ?? 0) > (a.ms ?? 0) ? b : a))
    const time = span(longest.ms ?? 0)
    return wordsOf({
      stream:
        names.length > 1 && names.length === families.length
          ? `all ${names.length} families`
          : listOf(names),
      text: group.every(({ text }) => text === longest.text)
        ? longest.text
        : longest.text.replace(time, `up to ${time}`),
    })
  })
}

/**
 * The one line. Short enough for a phone, and safe to send anywhere. One that
 * gets too long says once what many families share. Then it leaves out the last
 * families, and never the index, the exchanges, the copies or what was expected:
 * each of those is said once and is about every contract.
 */
function lineOf(
  report: NightlyReport,
  expected: readonly Said[],
  families: readonly string[],
  hasSecondCopy: boolean
): string {
  const streams = [...families, INDEX_STREAM, SPOT_STREAM]
  const line = (parts: readonly string[], notes: readonly string[]): string =>
    [
      `ktrader recorder ${report.day}:`,
      report.complete
        ? `complete. ${plural(report.files, "file")} for ${streams.length} streams, ${hasSecondCopy ? "two copies each" : "one copy each"}.`
        : "missing.",
      ...parts.map((part) => `${part}.`),
      ...(notes.length > 0 ? [`Expected: ${notes.join("; ")}.`] : []),
    ].join(" ")
  const whole = line(byStream(report.findings, streams), expected.map(wordsOf))
  if (whole.length <= LONGEST_LINE) return whole

  const isFamily = ({ stream = "" }: Said): boolean => families.includes(stream)
  const isOther = (said: Said): boolean => !isFamily(said)
  const ofFamilies = shared(report.findings.filter(isFamily), families)
  const ofOthers = byStream(report.findings.filter(isOther), streams)
  const notes = [
    ...shared(expected.filter(isFamily), families),
    ...expected.filter(isOther).map(wordsOf),
  ]
  let short: string
  do short = line([...ofFamilies, ...ofOthers], notes)
  while (short.length > LONGEST_LINE && ofFamilies.pop() !== undefined)
  return `${short.length <= LONGEST_LINE ? short : short.slice(0, LONGEST_LINE).replace(/\s+\S*$/, "")}${MORE}`
}

async function writeAtomic(path: string, body: string | Uint8Array) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(`${path}.tmp`, body)
  // Without this a power cut can leave an empty file under the final name.
  await syncFile(`${path}.tmp`)
  await rename(`${path}.tmp`, path)
}

/** Saves what was fetched, compressed, next to the day's files. */
async function store(
  options: NightlyOptions,
  file: string,
  text: string
): Promise<void> {
  const name = nightlyName(options.day, file)
  const body = file.endsWith(".gz") ? await pack(text) : text
  await writeAtomic(join(options.dir, name), body)
  await options.save(name)
}
