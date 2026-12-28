/**
 * From the parts of the shifts to the hour's file, in two stores.
 *
 * For every stream and every hour that is over, the packer reads the parts,
 * joins them (`join.ts`) and stores the result under the name the recorder on
 * a server uses, with the same entry in the day's manifest. So the reader, the
 * seal and the nightly check find what they expect.
 *
 * The order of things is what keeps the data safe:
 *
 * 1. The file is created only if there is none. Of two packers that run at the
 *    same time one creates it, and the other takes over what it finds.
 * 2. Every copy is read back from its store and its checksum compared.
 * 3. The entry goes into the manifest of each store.
 * 4. Only then are the hour's parts deleted, and only if every store that is
 *    set up holds a copy that read back right.
 *
 * A run that stops anywhere on the way leaves the parts where they are. The
 * next run finds the file, checks it and goes on from there.
 *
 * To carry gaps and open markets over from the hour before, and to leave out
 * what that hour already holds, the packer reads the hour before from the
 * store. Nothing of it leaves this file.
 *
 * A busy hour is far more text than there is memory for. So the parts stay
 * compressed in memory, and every file is written and read a piece at a time.
 * Between the pieces others get a turn: Vercel may run the shifts that are
 * recording at this moment in the same process, and they stamp what they hear.
 */
import { Readable } from "node:stream"
import { setImmediate as others } from "node:timers/promises"
import { createGunzip, createGzip } from "node:zlib"

import type { DocumentStore } from "@ktrader/db/blob"

import { parseManifest } from "../archive"
import type { FileEntry, Manifest } from "../archive"
import {
  dayOf,
  fileName,
  FORMAT,
  HOUR,
  hourOf,
  hourStart,
  manifestName,
  MINUTE,
  readLine,
  RECORDER,
  SEAL_RULE,
  SEALED_DAYS,
  sealedUntilOf,
} from "../format"
import type { Line } from "../format"
import { reasonOf, sentence } from "../log"
import type { Log } from "../log"
import { hourCounter } from "../pack"
import type { HourStats } from "../pack"
import { sha256 } from "../stores"
import type { Block } from "./blocks"
import { carryReader, joinBlocks } from "./join"
import type { Carry, ShiftBlocks } from "./join"
import { parsePartName, PARTS, SHIFTS, unpackPart } from "./parts"
import type { PartMeta, PartName } from "./parts"

/**
 * An hour is packed once it has been over for this long. A shift that began in
 * the hour has stopped by then and written its last part: see `LATEST_END`.
 */
export const PACK_AFTER = 9.5 * MINUTE
/** A shift stops recording at the latest this long after the hour it began in. */
export const LATEST_END = 8 * MINUTE
/** The first day anything was packed. The nightly check has nothing to check before it. */
export const FIRST_DAY = `${SHIFTS}/first-day.json`
/** A shift's own note about itself is of no use after a day. */
const KEEP_STATUS = 24 * HOUR
const READ_AT_ONCE = 16
/** Files are compressed and unpacked in pieces of this many bytes. */
const PIECE = 256 * 1024

export interface PackOptions {
  primary: DocumentStore
  /** Null when no second store is set up. */
  second: DocumentStore | null
  now: () => number
  log: Log
  /** No new hour is begun after this moment. */
  deadline: number
  /** When an hour is ready, counted from its end. `PACK_AFTER` unless given. */
  packAfterMs?: number
}

export interface PackedHour {
  stream: string
  hour: string
  /** How many shifts' parts went into it. 0 when it was only finished, not joined, in this run. */
  shifts: number
  lines: number
  bytes: number
  /** Gaps in the joined file, of any kind. */
  gaps: number
  /** Whether each store holds a copy that read back right. */
  copies: { primary: boolean; second: boolean }
}

/** What a run of the packer did. Names of streams, hours and counts, never a price or a market. */
export interface PackReport {
  hasSecondCopy: boolean
  packed: PackedHour[]
  /** Parts deleted after their hour was safe. */
  removedParts: number
  /** Parts that reached the store after their hour was packed. They were deleted unread. */
  lateParts: number
  /** Parts that were damaged, cut short or out of line, and were left out. */
  badParts: number
  /** Hours that have parts and are not packed yet, as "stream hour". */
  waiting: string[]
  problems: string[]
}

/** stream, then hour, then shift: the names of its parts by number. */
type Listed = Map<string, Map<string, Map<string, Map<number, PartName>>>>

/** Every name that starts with `prefix`, in order. */
export async function listAll(
  store: DocumentStore,
  prefix: string
): Promise<string[]> {
  const names: string[] = []
  for (let next: string | null | undefined; next !== null;) {
    const page = await store.list(prefix, next)
    names.push(...page.documents.map(({ name }) => name))
    next = page.next
  }
  return names.sort()
}

function inner<K, V>(map: Map<string, Map<K, V>>, key: string): Map<K, V> {
  let found = map.get(key)
  if (!found) map.set(key, (found = new Map<K, V>()))
  return found
}

/** Every part in the store. Names that no shift made are ignored. */
export async function listParts(store: DocumentStore): Promise<Listed> {
  const listed: Listed = new Map()
  for (const name of await listAll(store, `${PARTS}/`)) {
    const part = parsePartName(name)
    if (!part) continue
    const shifts = inner(inner(listed, part.stream), part.hour)
    inner(shifts, part.shift).set(part.n, part)
  }
  return listed
}

/** A part that is whole, still compressed. */
interface StoredPart extends Block {
  meta: PartMeta
}

/** Counts a stored hour. Null unless it is a whole file of this stream and hour. */
async function countPacked(
  body: Uint8Array,
  stream: string,
  hour: string
): Promise<HourStats | null> {
  const counter = hourCounter(hour)
  const isWhole = await readPacked(body, stream, hour, (lines) => {
    for (const line of lines) counter.add(line)
  })
  return isWhole ? counter.done() : null
}

/** Runs `work` on every item, a few at a time, and keeps the order. */
async function pool<T, R>(
  items: readonly T[],
  work: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      results[i] = await work(items[i] as T)
    }
  }
  await Promise.all(Array.from({ length: READ_AT_ONCE }, worker))
  return results
}

/**
 * Reads a stored hour and hands its plain lines to `take`, some at a time. False
 * unless it is a whole file of this stream and hour: then whatever was handed
 * out has to be forgotten.
 */
export async function readPacked(
  body: Uint8Array,
  stream: string,
  hour: string,
  take: (lines: readonly string[]) => void
): Promise<boolean> {
  const plain = Readable.from([body]).pipe(createGunzip({ chunkSize: PIECE }))
  const pieces = plain[Symbol.asyncIterator]() as AsyncIterator<Buffer>
  const decoder = new TextDecoder()
  let rest = ""
  let count = 0
  let last = ""
  try {
    for (;;) {
      let piece: IteratorResult<Buffer>
      try {
        piece = await pieces.next()
      } catch {
        // Damaged, or cut short.
        return false
      }
      if (piece.done) break
      const lines = (
        rest + decoder.decode(piece.value, { stream: true })
      ).split("\n")
      rest = lines.pop() ?? ""
      if (lines.length === 0) continue
      if (count === 0) {
        const first = lineOrNull(lines[0])
        if (
          first?.t !== "header" ||
          first.stream !== stream ||
          first.hour !== hour
        )
          return false
      }
      count += lines.length
      last = lines.at(-1) ?? ""
      take(lines)
    }
  } finally {
    plain.destroy()
  }
  // A whole file ends with a line break.
  if (rest !== "") return false
  const end = lineOrNull(last)
  return end?.t === "end" && end.lines === count - 1
}

function lineOrNull(text = ""): Line | null {
  try {
    return readLine(text)
  } catch {
    return null
  }
}

/**
 * A stored hour as its bytes: the lines, each with its line break, compressed.
 * They come some at a time, and are counted on the way.
 */
export async function packLines(
  pieces: Iterable<readonly string[]>,
  hour: string
): Promise<{ body: Uint8Array; stats: HourStats }> {
  const counter = hourCounter(hour)
  const gzip = createGzip({ chunkSize: PIECE })
  const packed: Buffer[] = []
  gzip.on("data", (some: Buffer) => packed.push(some))
  // What goes wrong is told to whoever writes or waits for the end.
  gzip.on("error", () => undefined)
  try {
    for (const lines of pieces) {
      if (lines.length === 0) {
        await others()
        continue
      }
      for (const line of lines) counter.add(line)
      const text = `${lines.join("\n")}\n`
      await new Promise<void>((resolve, reject) => {
        gzip.write(text, (error) => {
          if (error) reject(error)
          else resolve()
        })
      })
    }
    await new Promise<void>((resolve, reject) => {
      gzip.once("end", resolve).once("error", reject).end()
    })
  } finally {
    gzip.destroy()
  }
  return { body: new Uint8Array(Buffer.concat(packed)), stats: counter.done() }
}

const freshManifest = (day: string): Manifest => ({
  format: FORMAT,
  day,
  recorder: RECORDER,
  seal: { days: SEALED_DAYS, rule: SEAL_RULE },
  updatedTs: 0,
  files: [],
})

export async function manifestOf(
  store: DocumentStore,
  day: string
): Promise<Manifest | null> {
  const found = await store.read(manifestName(day))
  return found && parseManifest(found.body)
}

/**
 * Puts an entry into a day's manifest in one store, whoever else is writing to
 * it. A copy that was confirmed before stays confirmed.
 */
export async function enterFile(
  store: DocumentStore,
  day: string,
  entry: FileEntry,
  now: number
): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const found = await store.read(manifestName(day))
    const manifest = found ? parseManifest(found.body) : freshManifest(day)
    const old = manifest.files.find(({ name }) => name === entry.name)
    const merged: FileEntry =
      old?.sha256 === entry.sha256
        ? {
            ...entry,
            copies: {
              primary: old.copies.primary || entry.copies.primary,
              second: old.copies.second || entry.copies.second,
            },
          }
        : entry
    if (old && JSON.stringify(old) === JSON.stringify(merged)) return
    manifest.files = [
      ...manifest.files.filter(({ name }) => name !== entry.name),
      merged,
    ].sort((a, b) => (a.name < b.name ? -1 : 1))
    manifest.updatedTs = now
    const written = await store.compareAndSwap(
      manifestName(day),
      JSON.stringify(manifest),
      found?.etag ?? null
    )
    if (written !== null) return
  }
  throw new Error(
    `The manifest of ${day} kept changing while it was written. The next run tries again.`
  )
}

const isSafe = (entry: FileEntry | undefined, hasSecond: boolean): boolean =>
  entry !== undefined &&
  entry.copies.primary &&
  (entry.copies.second || !hasSecond)

/** Packs every hour that is over and has parts, oldest first. */
export async function packHours(options: PackOptions): Promise<PackReport> {
  const { primary, second, now, log } = options
  const packAfter = options.packAfterMs ?? PACK_AFTER
  const report: PackReport = {
    hasSecondCopy: second !== null,
    packed: [],
    removedParts: 0,
    lateParts: 0,
    badParts: 0,
    waiting: [],
    problems: [],
  }
  const listed = await listParts(primary)
  let hasFirstDay = false
  let secondFailed = false
  const manifests = new Map<string, Manifest | null>()
  const manifest = async (day: string): Promise<Manifest | null> => {
    if (!manifests.has(day)) manifests.set(day, await manifestOf(primary, day))
    return manifests.get(day) ?? null
  }
  const entryOf = async (
    stream: string,
    hour: string
  ): Promise<FileEntry | undefined> =>
    (await manifest(dayOf(hour)))?.files.find(
      ({ name }) => name === fileName(stream, hour)
    )

  for (const [stream, hours] of [...listed].sort(([a], [b]) =>
    a < b ? -1 : 1
  )) {
    let isStuck = false
    for (const hour of [...hours.keys()].sort()) {
      const label = `${stream} ${hour}`
      if (isStuck || now() < hourStart(hour) + HOUR + packAfter) {
        report.waiting.push(label)
        continue
      }
      if (now() > options.deadline) {
        report.waiting.push(label)
        isStuck = true
        continue
      }
      try {
        const done = await packOne(stream, hour)
        manifests.delete(dayOf(hour))
        if (done) report.packed.push(done)
        if (done && !hasFirstDay) {
          hasFirstDay = true
          if (!(await primary.read(FIRST_DAY)))
            await primary.compareAndSwap(
              FIRST_DAY,
              JSON.stringify({ day: dayOf(hour) }),
              null
            )
        }
      } catch (error) {
        // Later hours of this stream build on this one, so they wait.
        isStuck = true
        report.waiting.push(label)
        const problem = `${label} could not be packed: ${sentence(reasonOf(error))} Its parts are kept and the next run tries again.`
        report.problems.push(problem)
        log("error", problem)
      }
    }
  }

  // What the shifts wrote about themselves is of no use after a day.
  try {
    const old = (await listAll(primary, `${SHIFTS}/`)).filter((name) => {
      const stamp = /\/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/.exec(name)
      if (!stamp) return false
      const [, year, month, day, hour, minute, seconds] = stamp
      const ts = Date.parse(
        `${year}-${month}-${day}T${hour}:${minute}:${seconds}Z`
      )
      return now() - ts > KEEP_STATUS
    })
    await primary.remove(old)
  } catch (error) {
    log(
      "warn",
      `Old notes of the shifts could not be deleted: ${sentence(reasonOf(error))}`
    )
  }
  return report

  /** One hour of one stream. Null when it was packed before and only late parts were left. */
  async function packOne(
    stream: string,
    hour: string
  ): Promise<PackedHour | null> {
    const name = fileName(stream, hour)
    const names = [...(listed.get(stream)?.get(hour)?.values() ?? [])]
      .flatMap((parts) => [...parts.values()])
      .map((part) => part.name)

    if (isSafe(await entryOf(stream, hour), second !== null)) {
      // Packed and safe in an earlier run. What is left came too late to be part of it.
      await primary.remove(names)
      report.lateParts += names.length
      return null
    }

    let shifts = 0
    let stats: HourStats | null = null
    let body = (await primary.read(name))?.body ?? null
    if (body) stats = await countPacked(body, stream, hour)
    if (!body || !stats) {
      const damaged = body !== null
      const inputs = await readShifts(stream, hour)
      shifts = inputs.length
      const carry = await carryFor(stream, hour)
      const joined = await packLines(
        joinBlocks(stream, hour, inputs, carry),
        hour
      )
      // Whoever creates the file first decides what the hour holds.
      const created = damaged
        ? await primary.write(name, joined.body)
        : await primary.compareAndSwap(name, joined.body, null)
      body = joined.body
      stats = joined.stats
      if (created === null) {
        const theirs = (await primary.read(name))?.body ?? null
        const other = theirs && (await countPacked(theirs, stream, hour))
        if (!theirs || !other)
          throw new Error(
            "another run wrote the hour at the same time and what it left cannot be read"
          )
        body = theirs
        stats = other
        shifts = 0
      }
    }

    const sum = sha256(body)
    const readsBack = async (store: DocumentStore): Promise<boolean> => {
      const stored = (await store.read(name))?.body
      return stored !== undefined && sha256(stored) === sum
    }
    const copies = { primary: await readsBack(primary), second: false }
    // A store that failed once in this run is left alone for the rest of it: every try costs time.
    if (second && !secondFailed)
      try {
        if (!(await readsBack(second))) await second.write(name, body)
        copies.second = await readsBack(second)
      } catch (error) {
        secondFailed = true
        const problem = `The second copy of ${stream} ${hour} could not be written: ${sentence(reasonOf(error))} The parts are kept until it is.`
        report.problems.push(problem)
        log("warn", problem)
      }

    const entry: FileEntry = {
      name,
      kind: "hour",
      stream,
      hour,
      bytes: body.length,
      sha256: sum,
      sealedUntil: new Date(sealedUntilOf(name) ?? 0).toISOString(),
      stats,
      copies,
    }
    if (second && copies.second)
      try {
        await enterFile(second, dayOf(hour), entry, now())
      } catch (error) {
        // A copy that is not in its store's own list does not count as one yet.
        secondFailed = true
        copies.second = false
        const problem = `The second copy of ${stream} ${hour} could not be listed in its store: ${sentence(reasonOf(error))} The parts are kept until it is.`
        report.problems.push(problem)
        log("warn", problem)
      }
    await enterFile(primary, dayOf(hour), entry, now())

    const packed: PackedHour = {
      stream,
      hour,
      shifts,
      lines: stats.lines,
      bytes: body.length,
      gaps: stats.gaps.length,
      copies,
    }
    if (!isSafe(entry, second !== null)) {
      const problem = `${stream} ${hour} is packed, but not every copy read back right. Its parts are kept and the next run checks again.`
      report.problems.push(problem)
      log("warn", problem)
      return packed
    }
    // Only now, with every copy read back, are the parts no longer needed.
    await primary.remove(names)
    report.removedParts += names.length
    return packed
  }

  /** What the hour before left behind. Null when there is no file for it. */
  async function carryFor(stream: string, hour: string): Promise<Carry | null> {
    const before = hourOf(hourStart(hour) - HOUR)
    const entry = await entryOf(stream, before)
    if (!entry) {
      if (listed.get(stream)?.has(before))
        throw new Error(`the hour before, ${before}, is not packed yet`)
      return null
    }
    const name = fileName(stream, before)
    for (const store of [primary, second]) {
      const body = (await store?.read(name))?.body
      if (!body || sha256(body) !== entry.sha256) continue
      const reader = carryReader()
      const isWhole = await readPacked(body, stream, before, (lines) => {
        for (const line of lines) reader.add(readLine(line))
      })
      if (isWhole) return reader.done()
    }
    throw new Error(
      `the hour before, ${before}, cannot be read from any store, or is damaged`
    )
  }

  /** The lines of every shift that has parts of this hour, as far as its parts are whole and in line. */
  async function readShifts(
    stream: string,
    hour: string
  ): Promise<ShiftBlocks[]> {
    const end = hourStart(hour) + HOUR - 1
    const after = hourOf(end + 1)
    const inputs: ShiftBlocks[] = []
    for (const [shift, parts] of listed.get(stream)?.get(hour) ?? []) {
      const mine = await readRun(parts)
      report.badParts += parts.size - mine.length
      const last = mine.at(-1)
      if (!last) continue
      // What the shift heard after the hour only counts when the hour itself is complete.
      const later =
        last.meta.toTs >= end
          ? await readRun(
              listed.get(stream)?.get(after)?.get(shift) ??
                new Map<number, PartName>(),
              last
            )
          : []
      const tail = later.at(-1) ?? last
      inputs.push({
        shift,
        startedTs: last.meta.startedTs,
        lines: mine,
        later,
        toTs: tail.meta.toTs,
        provenTs: tail.meta.provenTs,
      })
    }
    return inputs
  }

  /** Parts 1, 2, 3 and so on of one shift, up to the first that is missing, damaged or does not follow on. */
  async function readRun(
    parts: Map<number, PartName>,
    before?: StoredPart
  ): Promise<StoredPart[]> {
    const names: PartName[] = []
    for (let n = 1; parts.has(n); n++) names.push(parts.get(n) as PartName)
    const read = await pool(names, async (name) => {
      const body = (await primary.read(name.name))?.body
      await others()
      const part = body && unpackPart(body, name)
      if (!part) return null
      // Only the compressed part is kept. It was whole just now, so it unpacks again.
      return {
        meta: part.meta,
        count: part.lines.length,
        read: () => unpackPart(body, name)?.lines ?? [],
      }
    })
    const run: StoredPart[] = []
    let reached = before?.meta.toTs ?? null
    for (const part of read) {
      if (!part || (reached !== null && part.meta.fromTs !== reached)) break
      run.push(part)
      reached = part.meta.toTs
    }
    return run
  }
}
