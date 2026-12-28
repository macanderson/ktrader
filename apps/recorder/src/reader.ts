/**
 * Reads what the recorder stored, and keeps the seal.
 *
 * The newest four weeks are sealed so that an honest test always has fresh data
 * nobody has looked at. This reader refuses a sealed file unless the caller
 * gives a written reason. The reason is saved in the store and logged before
 * the first byte is handed out. Read recordings through this file only.
 */
import { Readable } from "node:stream"
import { createGunzip } from "node:zlib"

import { parseManifest } from "./archive"
import type { FileEntry, Manifest } from "./archive"
import {
  dayOf,
  fileName,
  HOUR,
  hourOf,
  hourStart,
  manifestName,
  parseName,
  readLine,
  ROOT,
  SEAL_RULE,
  sealedUntilOf,
} from "./format"
import type { Line } from "./format"
import type { Log } from "./log"
import type { GapStat } from "./pack"
import { checkVenueName } from "./sources"
import { sha256 } from "./stores"
import type { FileStore } from "./stores"

/** The file is sealed and no reason was given to open it. */
export class SealedError extends Error {
  override readonly name = "SealedError"
}

/** Why a sealed file is opened anyway. It is kept for good. */
export interface Unseal {
  /** A sentence that someone else can judge later. */
  reason: string
  /** Who is asking. */
  who?: string
}

export interface ReadOptions {
  /** The time now, epoch ms. */
  now: number
  unseal?: Unseal
  log?: Log
}

/** A reason shorter than this says nothing. */
const SHORTEST_REASON = 20

/** A day's manifest from a store. Null when nothing was stored for that day. Manifests are never sealed. */
export async function readManifest(
  store: FileStore,
  day: string
): Promise<Manifest | null> {
  const body = await store.read(manifestName(day))
  return body && parseManifest(body)
}

/**
 * The bytes of one stored file, after the seal and the checksum were checked.
 * Throws a `SealedError` for a sealed file without a written reason.
 */
export async function readStored(
  store: FileStore,
  name: string,
  { now, unseal, log }: ReadOptions
): Promise<{ entry: FileEntry; body: Uint8Array }> {
  const until = sealedUntilOf(name)
  if (until === null)
    throw new Error(`${name} is not a file the recorder stored.`)
  const day = parseName(name)?.day ?? ""
  if (now < until) {
    const reason = unseal?.reason.trim() ?? ""
    if (reason.length < SHORTEST_REASON)
      throw new SealedError(
        `${name} is sealed until ${new Date(until).toISOString()}. ${SEAL_RULE} To read it anyway, pass unseal with a reason of at least ${SHORTEST_REASON} characters.`
      )
    // Kept before anything is read, so that no look goes unrecorded.
    const who = unseal?.who ?? "unknown"
    const note = { ts: now, name, reason, who }
    await store.put(
      `${ROOT}/unsealed/${now}-${name.replace(/^.*\//, "")}.json`,
      new TextEncoder().encode(JSON.stringify(note))
    )
    log?.(
      "warn",
      `The sealed file ${name} was opened by ${who}. Reason: ${reason}`
    )
  }
  const entry = (await readManifest(store, day))?.files.find(
    (file) => file.name === name
  )
  const body = await store.read(name)
  if (!entry || !body)
    throw new Error(
      `${name} is not in the ${store.label}. Look at the day's manifest for what was stored.`
    )
  if (sha256(body) !== entry.sha256)
    throw new Error(
      `${name} in the ${store.label} is damaged: its checksum is not the one in the manifest. Read the other copy.`
    )
  return { entry, body }
}

export interface RecordedHour {
  entry: FileEntry
  /**
   * Gaps that were only found in the next hour and reach back into this one:
   * from their `fromTs` on, the order books of this hour are in doubt too.
   */
  laterDoubts: GapStat[]
  /** The lines of the hour, in the order they arrived. */
  lines(): AsyncGenerator<Line>
}

/** Opens one recorded hour of one stream, such as ("KXBTC15M", "2026-12-28T15"). */
export async function readHour(
  store: FileStore,
  stream: string,
  hour: string,
  options: ReadOptions
): Promise<RecordedHour> {
  const { entry, body } = await readStored(
    store,
    fileName(stream, hour),
    options
  )
  const end = hourStart(hour) + HOUR
  const next = hourOf(end)
  const after = (await readManifest(store, dayOf(next)))?.files.find(
    (file) => file.stream === stream && file.hour === next
  )
  return {
    entry,
    laterDoubts: (after?.stats?.gaps ?? []).filter(
      ({ fromTs }) => fromTs !== null && fromTs < end
    ),
    lines: () => linesOf(body),
  }
}

/** Unpacks a stored hour line by line. */
export async function* linesOf(body: Uint8Array): AsyncGenerator<Line> {
  const text = Readable.from([body]).pipe(createGunzip())
  const decoder = new TextDecoder()
  let rest = ""
  for await (const chunk of text as AsyncIterable<Buffer>) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n")
    rest = lines.pop() ?? ""
    for (const line of lines) if (line !== "") yield checkedLine(line)
  }
  if (rest !== "") yield checkedLine(rest)
}

/** A price from an exchange this project may not use is never handed out. */
function checkedLine(text: string): Line {
  const line = readLine(text)
  if (line.t === "spot" || line.t === "halt") checkVenueName(line.venue)
  return line
}
