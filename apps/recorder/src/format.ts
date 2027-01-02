/**
 * The recorded files: what a line looks like, what a file is called and which
 * files are sealed.
 *
 * A file holds one stream and one hour (UTC, by the time a message arrived). It
 * is text, one JSON object per line: a header first, an `end` line last. Every
 * line carries `ts`, the time its source stamped (Kalshi's or the exchange's,
 * null when it gave none), and `seenTs`, the time it arrived here. Messages from
 * Kalshi are kept whole in `msg`, exactly as they were sent.
 */

export const FORMAT = 1
export const RECORDER = "0.1.0"

export const SECOND = 1_000
export const MINUTE = 60 * SECOND
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

/** Everything the recorder stores lives under this name. */
export const ROOT = "recordings"

/**
 * The name of a server's health report in the store for health reports
 * (`healthStore` in `config.ts`), which on AWS is the Blob store and not the
 * primary one. The web app reads it there, because nothing can reach the server.
 */
export const SERVER_HEALTH = `${ROOT}/server/health.json`

/**
 * The newest four weeks are sealed: an honest test needs fresh data nobody has
 * looked at. Recording them is fine. Reading them is not.
 */
export const SEALED_DAYS = 28
export const SEAL_RULE =
  "A file is sealed until 28 days after its hour ended. Do not read, plot or summarise a sealed file. The reader refuses one unless it is given a written reason, and logs that reason."

/** Why data is missing. The first five are the owner's own list. */
export type GapCause =
  | "lost connection"
  | "restart"
  | "sequence gap"
  | "disk full"
  | "slow consumer"
  /** A change did not fit the order book, or a fresh book differed from ours. */
  | "book mismatch"
  /** Kalshi's weekly maintenance. */
  | "maintenance"
  /** Connected, but the source sent nothing. */
  | "quiet"
  /** Kalshi does not let this key read it. */
  | "refused"
  /** A source sent more than its limit, so it was hung up on for a while. */
  | "flood"

/** One of Kalshi's messages, as it was sent. */
export type Raw = Record<string, unknown>

interface Stamped {
  /** The source's own time, epoch ms. Null when it gave none. */
  ts: number | null
  /** When it arrived here, epoch ms. */
  seenTs: number
  /**
   * The microseconds after `seenTs`, 0 to 999: it arrived at `seenTs * 1000 + seenUs`. Only on
   * lines that came from outside. Missing in files of an older recorder, and where the
   * clock could not be read that finely.
   */
  seenUs?: number
}

/** A message from Kalshi's socket. */
interface FromKalshi extends Stamped {
  /** When Kalshi sent it, and its number on its channel. Null when Kalshi left them out. */
  sentTs: number | null
  seq: number | null
  msg: Raw
}

export type Line =
  | (Stamped & {
      t: "header"
      format: number
      stream: string
      hour: string
      recorder: string
      /** Both sides of every order book are YES prices. */
      bookPrices: "yes"
      sealedUntilTs: number
    })
  /**
   * A whole order book: Kalshi's, or our own copy of it at the start of an hour and where Kalshi's was not the newest.
   * An hour that was joined from shifts also has `handover`: our own copy at the
   * moment the file goes on with another shift's changes. `shift` names the shift
   * whose changes follow.
   */
  | (FromKalshi & {
      t: "snapshot"
      src: "kalshi" | "checkpoint" | "handover"
      shift?: string
    })
  /** One change to an order book. */
  | (FromKalshi & { t: "delta" })
  | (FromKalshi & { t: "trade" })
  /** News about a market or an event. `type` is Kalshi's name for the message. */
  | (FromKalshi & { t: "market"; type: string })
  | (FromKalshi & { t: "index"; coin: string })
  | (Stamped & {
      t: "spot"
      venue: string
      coin: string
      bid: number
      ask: number
      last: number | null
      /** The exchange's microseconds after `ts`, which is when these best prices were current. */
      tsUs?: number
      /**
       * Only when a trade on Bitstamp brought this line: when that trade was, by the exchange.
       * `ts` is older then, because a trade says nothing of the best prices.
       */
      tradeTs?: number
      tradeUs?: number
    })
  /** The best prices of a fast feed with their sizes. `sentTs` is when the exchange sent the message, null when it does not say. */
  | (Stamped & {
      t: "quote"
      sentTs: number | null
      /** The exchange's microseconds after `ts` and after `sentTs`. Missing where that one is null. */
      tsUs?: number
      sentUs?: number
      venue: string
      coin: string
      bid: number
      bidQty: number
      ask: number
      askQty: number
    })
  /** One trade on a fast feed. */
  | (Stamped & {
      t: "print"
      sentTs: number | null
      /** The exchange's microseconds after `ts` and after `sentTs`. Missing where that one is null. */
      tsUs?: number
      sentUs?: number
      venue: string
      coin: string
      id: string
      price: number
      qty: number
      /** Who crossed the spread. */
      taker: "buy" | "sell" | null
    })
  /** An exchange stopped matching orders, or with null started again. */
  | (Stamped & {
      t: "halt"
      venue: string
      coin: string
      halted: string | null
    })
  /** A market is recorded from here on, or no longer. */
  | (Stamped & {
      t: "follow"
      ticker: string
      openTs: number | null
      closeTs: number | null
    })
  | (Stamped & { t: "unfollow"; ticker: string })
  /**
   * Data is missing from `fromTs` on (null: nothing before is known). Without a
   * scope it is the whole stream, otherwise one market, coin or exchange. It
   * ends at the `resume` line with the same id, and for an order book at the
   * next snapshot of that market. `carried` repeats a gap that began in an
   * earlier file.
   */
  | (Stamped & {
      t: "gap"
      id: string
      cause: GapCause
      fromTs: number | null
      scope?: string
      carried?: true
    })
  | (Stamped & { t: "resume"; id: string; toTs: number })
  /**
   * How far the clock behind every `seenTs` was off. README.md, "The clock". All `Us` are
   * microseconds. Null is unknown, never zero, and `why` says the reason.
   */
  | (Stamped & {
      t: "clock"
      /** When it was measured: by the clock itself, since 1970, and by the monotonic clock, since the machine started. */
      wallUs: number
      monoUs: number
      /** Our clock minus the true time. Above zero: ours is ahead, and the true time of a line is its time minus this. */
      offsetUs: number | null
      /** The true offset is within this of `offsetUs`: root dispersion plus half the root delay. */
      errorUs: number | null
      rootDelayUs: number | null
      rootDispersionUs: number | null
      /** The time server it follows, and how many steps we are from a reference clock. */
      source: string | null
      stratum: number | null
      synchronised: boolean | null
      /** When that server was last compared with, epoch ms. */
      refTs: number | null
      /** By how much somebody set the clock since the `clock` line before: 0 when nobody did. Null on the first line of a run. */
      stepUs: number | null
      why?: string
    })
  /** The recorder was told to stop. */
  | (Stamped & { t: "stop"; reason: string })
  /** The hour is over. `lines` counts every line before this one. */
  | (Stamped & { t: "end"; lines: number })

export type LineOf<T extends Line["t"]> = Extract<Line, { t: T }>

/** A line as it stands in a file, with its line break. `t` always comes first. */
export const writeLine = (line: Line): string => `${JSON.stringify(line)}\n`

/** Reads one line of a file. Throws when it is not a line of this format. */
export function readLine(text: string): Line {
  const line = JSON.parse(text) as Partial<Line> | null
  if (
    typeof line !== "object" ||
    line === null ||
    typeof line.t !== "string" ||
    typeof line.seenTs !== "number"
  )
    throw new Error(`not a recorded line: ${text.slice(0, 80)}`)
  return line as Line
}

/** The market a snapshot, a change or a trade is about. */
export function tickerOf(msg: Raw): string | null {
  const ticker = msg.market_ticker ?? msg.ticker
  return typeof ticker === "string" ? ticker : null
}

/** The hour a moment falls in, as "2026-12-28T15" (UTC). */
export const hourOf = (ts: number): string =>
  new Date(ts).toISOString().slice(0, 13)

export const hourStart = (hour: string): number => Date.parse(`${hour}:00:00Z`)

export const dayOf = (hour: string): string => hour.slice(0, 10)

export const dayStart = (day: string): number => Date.parse(`${day}T00:00:00Z`)

export const dayAt = (ts: number): string =>
  new Date(ts).toISOString().slice(0, 10)

/** The 24 hours of a day, in order. */
export const hoursOf = (day: string): string[] =>
  Array.from({ length: 24 }, (_, hour) => hourOf(dayStart(day) + hour * HOUR))

const STREAM = /^[A-Z0-9]+$/
const HOUR_NAME = /^\d{4}-\d\d-\d\dT\d\d$/

export const isHourName = (text: string): boolean => HOUR_NAME.test(text)

/**
 * What an hour is stored as. Sorting names sorts by time, then by stream:
 * recordings/2026-12-28/2026-12-28T15.KXBTC15M.ndjson.gz
 */
export function fileName(stream: string, hour: string): string {
  if (!STREAM.test(stream)) throw new Error(`not a stream name: ${stream}`)
  if (!HOUR_NAME.test(hour) || Number.isNaN(hourStart(hour)))
    throw new Error(`not an hour: ${hour}`)
  return `${ROOT}/${dayOf(hour)}/${hour}.${stream}.ndjson.gz`
}

export const manifestName = (day: string): string =>
  `${ROOT}/${day}/manifest.json`

/** What the nightly check fetched and found, next to the day's files. */
export const nightlyName = (day: string, file: string): string =>
  `${ROOT}/${day}/nightly/${file}`

export interface StoredName {
  day: string
  /** Null for files that belong to a whole day. */
  hour: string | null
  stream: string | null
}

/** Takes a stored name apart. Null when the recorder did not make it. */
export function parseName(name: string): StoredName | null {
  const match =
    /^recordings\/(\d{4}-\d\d-\d\d)\/(?:(\d{4}-\d\d-\d\dT\d\d)\.([A-Z0-9]+)\.ndjson\.gz|manifest\.json|nightly\/[\w.-]+)$/.exec(
      name
    )
  if (!match) return null
  const [, day = "", hour, stream] = match
  if (Number.isNaN(dayStart(day))) return null
  if (hour !== undefined && dayOf(hour) !== day) return null
  return { day, hour: hour ?? null, stream: stream ?? null }
}

/** When an hour's file may be read: 28 days after the hour ended. */
export const sealedUntil = (hour: string): number =>
  hourStart(hour) + HOUR + SEALED_DAYS * DAY

/** What a day's nightly files may be read from: 28 days after the day ended. */
export const daySealedUntil = (day: string): number =>
  dayStart(day) + DAY + SEALED_DAYS * DAY

/** The nightly check's own findings: hours and counts, no prices. Like a manifest, it may always be read. */
export const REPORT = "report.json"

/**
 * Until when a stored file is sealed. Null for a name the recorder did not
 * make. A manifest and the nightly report hold counts only and are never
 * sealed: their time is 0.
 */
export function sealedUntilOf(name: string): number | null {
  const parsed = parseName(name)
  if (!parsed) return null
  if (parsed.hour !== null) return sealedUntil(parsed.hour)
  const open = [manifestName(parsed.day), nightlyName(parsed.day, REPORT)]
  return open.includes(name) ? 0 : daySealedUntil(parsed.day)
}
