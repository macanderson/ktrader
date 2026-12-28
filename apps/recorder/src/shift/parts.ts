/**
 * The parts a shift writes. A shift has no disk that lasts, so every 15 seconds
 * it puts what it heard into the store as one small compressed file per stream:
 *
 * recordings/parts/KXBTC15M/2026-12-28/2026-12-28T15/20261228T150502123Zk3f9-0007.ndjson.gz
 *
 * The first line of a part says what it holds. The lines after it are the
 * recorded lines, exactly as the recorder on a server writes them. A part is
 * put into the store in one piece, and its first line counts the others, so a
 * part that was cut short is never taken for a whole one.
 *
 * Parts are raw material for the packer. The reader does not know their names
 * and refuses them.
 */
import { gunzipSync, gzipSync } from "node:zlib"

import { dayOf, FORMAT, hourStart, ROOT } from "../format"

/** Everything the shifts write before it is packed. */
export const PARTS = `${ROOT}/parts`

export interface PartMeta {
  t: "part"
  format: number
  shift: string
  stream: string
  hour: string
  /** 1 for the shift's first part of this stream and hour, then 2, 3 and so on. */
  n: number
  /** The part holds every line of the stream that arrived after `fromTs` and up to `toTs`. */
  fromTs: number
  toTs: number
  /** How many recorded lines follow. */
  lines: number
  /** When the shift began. */
  startedTs: number
  /**
   * When the shift last heard an order book or a change to one, on any stream.
   * Kalshi numbers these messages, so up to this moment the shift knows that it
   * missed none. Null before the first one.
   */
  provenTs: number | null
  /** The shift ended as planned and this is its last part of the stream. */
  last: boolean
}

/** Where every shift says how it is doing. Counts and sentences, never a price or a market. */
export const SHIFTS = `${ROOT}/shifts`

export const statusName = (shift: string): string => `${SHIFTS}/${shift}.json`

/** What a shift writes about itself every time it writes parts. The health answer is made from these. */
export interface ShiftStatus {
  shift: string
  startedTs: number
  /** When it plans to stop recording. */
  endTs: number
  /** When this was written. */
  beatTs: number
  /** True once it has stopped and written its last parts. */
  ended: boolean
  /** Whether its connection to Kalshi was open, and how many markets it recorded. */
  connected: boolean
  markets: number
  /** By stream: parts written, the lines in them, and up to when the newest part reaches. */
  streams: Record<
    string,
    { parts: number; lines: number; partTs: number | null }
  >
  /** Parts that could not be written at the first try. */
  failedWrites: number
  /** What went wrong, one sentence each. */
  problems: string[]
}

/** Names a shift so that sorting names sorts by start: its start to the millisecond, then four random characters. */
export function shiftId(startTs: number, random: () => number): string {
  const stamp = new Date(startTs).toISOString().replace(/[-:.]/g, "")
  const tail = Math.floor(random() * 36 ** 4)
    .toString(36)
    .padStart(4, "0")
  return `${stamp}${tail}`
}

/** The folder of one stream's parts for one hour, with a slash at the end. */
export const partFolder = (stream: string, hour: string): string =>
  `${PARTS}/${stream}/${dayOf(hour)}/${hour}/`

export function partName(
  stream: string,
  hour: string,
  shift: string,
  n: number
): string {
  if (!/^[A-Z0-9]+$/.test(stream)) throw new Error(`not a stream: ${stream}`)
  if (!/^[A-Za-z0-9]+$/.test(shift)) throw new Error(`not a shift: ${shift}`)
  if (Number.isNaN(hourStart(hour))) throw new Error(`not an hour: ${hour}`)
  return `${partFolder(stream, hour)}${shift}-${String(n).padStart(4, "0")}.ndjson.gz`
}

export interface PartName {
  name: string
  stream: string
  hour: string
  shift: string
  n: number
}

const NAME =
  /^recordings\/parts\/([A-Z0-9]+)\/(\d{4}-\d\d-\d\d)\/(\d{4}-\d\d-\d\dT\d\d)\/([A-Za-z0-9]+)-(\d{4,})\.ndjson\.gz$/

/** Takes the name of a part apart. Null when no shift made it. */
export function parsePartName(name: string): PartName | null {
  const match = NAME.exec(name)
  if (!match) return null
  const [, stream = "", day, hour = "", shift = "", n] = match
  if (Number.isNaN(hourStart(hour)) || dayOf(hour) !== day) return null
  return { name, stream, hour, shift, n: Number(n) }
}

/** A part as it is stored. `lines` are whole lines without their line breaks. */
export function packPart(
  meta: Omit<PartMeta, "t" | "format" | "lines">,
  lines: readonly string[]
): Uint8Array {
  const first: PartMeta = {
    t: "part",
    format: FORMAT,
    ...meta,
    lines: lines.length,
  }
  const text = [JSON.stringify(first), ...lines, ""].join("\n")
  return new Uint8Array(gzipSync(text))
}

export interface Part {
  meta: PartMeta
  /** The recorded lines, without their line breaks. */
  lines: string[]
}

/**
 * Opens a stored part. Null when it is damaged, stops short or says something
 * else than its name: such a part is treated as if it had never been written.
 */
export function unpackPart(body: Uint8Array, name?: PartName): Part | null {
  let text: string
  try {
    text = gunzipSync(body).toString("utf8")
  } catch {
    return null
  }
  const lines = text.split("\n")
  // A whole part ends with a line break.
  if (lines.pop() !== "") return null
  let meta: Partial<PartMeta> | null
  try {
    meta = JSON.parse(lines.shift() ?? "") as Partial<PartMeta> | null
  } catch {
    return null
  }
  if (
    typeof meta !== "object" ||
    meta === null ||
    meta.t !== "part" ||
    meta.format !== FORMAT ||
    typeof meta.shift !== "string" ||
    typeof meta.stream !== "string" ||
    typeof meta.hour !== "string" ||
    typeof meta.n !== "number" ||
    typeof meta.fromTs !== "number" ||
    typeof meta.toTs !== "number" ||
    typeof meta.startedTs !== "number" ||
    meta.lines !== lines.length
  )
    return null
  if (
    name &&
    (meta.shift !== name.shift ||
      meta.stream !== name.stream ||
      meta.hour !== name.hour ||
      meta.n !== name.n)
  )
    return null
  return {
    meta: {
      t: "part",
      format: FORMAT,
      shift: meta.shift,
      stream: meta.stream,
      hour: meta.hour,
      n: meta.n,
      fromTs: meta.fromTs,
      toTs: meta.toTs,
      lines: lines.length,
      startedTs: meta.startedTs,
      provenTs: typeof meta.provenTs === "number" ? meta.provenTs : null,
      last: meta.last === true,
    },
    lines,
  }
}
