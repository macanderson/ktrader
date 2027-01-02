/**
 * The write-ahead files: every line goes here first, one plain text file per
 * stream and hour, and reaches the disk on a short timer. A crash therefore
 * loses at most that timer's worth, and the next start finds the files, cuts
 * off a half-written last line and says how far each stream got.
 */
import {
  appendFileSync,
  closeSync,
  createReadStream,
  fdatasync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  truncateSync,
  write,
} from "node:fs"
import { open } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import {
  FORMAT,
  hourOf,
  readLine,
  RECORDER,
  sealedUntil,
  writeLine,
} from "./format"
import type { Line } from "./format"

const writeAt = promisify(write) as (
  fd: number,
  data: Uint8Array,
  offset: number,
  length: number,
  position: number
) => Promise<{ bytesWritten: number }>
const syncData = promisify(fdatasync)

/** An hour that is over and complete on disk. */
export interface ClosedHour {
  stream: string
  hour: string
  path: string
}

export interface JournalOptions {
  /** The folder of the write-ahead files. */
  dir: string
  /** A finished hour, ready to be compressed. */
  onClosed: (closed: ClosedHour) => void
  /** Writing failed. The lines are kept and written again at the same place. */
  onError: (error: Error) => void
}

/** How far a stream got before the last stop or crash. */
export interface Recovered {
  /** When the last line that reached the disk arrived. Null when there is none. */
  lastSeenTs: number | null
  /** Bytes of a half-written line that were cut off. */
  cutBytes: number
}

/** Called when a stream's file for an hour is opened, before anything else is written to it. */
export type OnStart = (hour: string) => void

interface OpenFile {
  stream: string
  hour: string
  path: string
  /** Null until the file is opened, which happens when it is first written. */
  fd: number | null
  /** An earlier process began this file. It is continued, not made. */
  resumed: boolean
  /** Bytes that are safely on disk. The next write goes exactly here. */
  size: number
  /** Lines so far, those still in memory included. */
  lines: number
  pending: string[]
  pendingBytes: number
  writing: boolean
  /** The hour is over: close it once everything is on disk. */
  ended: boolean
}

interface Leftover {
  hour: string
  path: string
  size: number
  lines: number
  last: Line | null
}

const NAME = /^(\d{4}-\d\d-\d\dT\d\d)\.([A-Z0-9]+)\.ndjson$/

export class Journal {
  private readonly streams = new Map<string, OnStart>()
  private readonly open = new Map<string, OpenFile>()
  /** Hours that are over but not yet wholly on disk. */
  private readonly ending = new Set<OpenFile>()
  /** Files of the running hour that an earlier process left behind, by stream. */
  private readonly leftovers = new Map<string, Leftover>()
  private flushing: Promise<void> | null = null
  private flushingNext: Promise<void> | null = null

  private constructor(private readonly options: JournalOptions) {
    mkdirSync(options.dir, { recursive: true })
  }

  /**
   * Opens the folder and looks at what an earlier process left behind. Hours
   * that are over are closed with a gap marker and handed on. Files of the
   * running hour are kept and continued.
   */
  static async open(
    options: JournalOptions,
    now: number
  ): Promise<{ journal: Journal; recovered: Map<string, Recovered> }> {
    const journal = new Journal(options)
    return { journal, recovered: await journal.recover(now) }
  }

  private async recover(now: number): Promise<Map<string, Recovered>> {
    const found = new Map<string, Recovered>()
    const names = readdirSync(this.options.dir).sort()
    for (const name of names) {
      const match = NAME.exec(name)
      if (!match) continue
      const [, hour = "", stream = ""] = match
      const path = join(this.options.dir, name)
      const scan = await scanFile(path)
      if (scan.cutBytes > 0) truncateSync(path, scan.size)
      const last = lastLine(scan.lastLine)
      const before = found.get(stream)
      found.set(stream, {
        lastSeenTs: last?.seenTs ?? before?.lastSeenTs ?? null,
        cutBytes: (before?.cutBytes ?? 0) + scan.cutBytes,
      })
      const left = { hour, path, size: scan.size, lines: scan.lines, last }
      if (hour === hourOf(now)) this.leftovers.set(stream, left)
      else this.finish(stream, left, now)
    }
    return found
  }

  /**
   * An hour that an earlier process left behind is over. Says in the file that
   * it stops short, unless it was closed properly, and hands it on.
   */
  private finish(stream: string, left: Leftover, now: number): void {
    const { hour, path, last } = left
    const lines: Line[] = []
    const stamp = { ts: null, seenTs: now }
    if (left.lines === 0) lines.push(header(stream, hour, now))
    if (last?.t !== "end") {
      const fromTs = last?.seenTs ?? null
      lines.push({
        t: "gap",
        ...stamp,
        id: restartGapId(fromTs),
        cause: "restart",
        fromTs,
      })
      lines.push({ t: "end", ...stamp, lines: left.lines + lines.length })
    }
    if (lines.length > 0) {
      const fd = openSync(path, "a")
      try {
        appendFileSync(fd, lines.map(writeLine).join(""))
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
    }
    this.options.onClosed({ stream, hour, path })
  }

  /** Names a stream. From now on it gets a file for every hour, even an empty one. */
  add(stream: string, onStart: OnStart = () => undefined): void {
    this.streams.set(stream, onStart)
  }

  /** Adds a line to its stream's file for the hour it arrived in. */
  write(stream: string, line: Line): void {
    const file = this.fileFor(stream, line.seenTs)
    const text = writeLine(line)
    file.pending.push(text)
    file.pendingBytes += Buffer.byteLength(text)
    file.lines += 1
  }

  /** Closes the hours that are over and opens the new ones. Call it often. */
  roll(now: number): void {
    for (const stream of this.streams.keys()) this.fileFor(stream, now)
    // What an earlier process left of a stream that is no longer recorded.
    for (const [stream, left] of this.leftovers) {
      if (left.hour === hourOf(now)) continue
      this.leftovers.delete(stream)
      this.finish(stream, left, now)
    }
  }

  /** Bytes that are waiting in memory to be written. */
  get backlogBytes(): number {
    let bytes = 0
    for (const file of [...this.open.values(), ...this.ending])
      bytes += file.pendingBytes
    return bytes
  }

  /** How many files are open, for the memory check. */
  get openFiles(): number {
    return this.open.size + this.ending.size
  }

  /** Writes everything that is waiting and makes sure it is on the disk. */
  flush(): Promise<void> {
    if (!this.flushing) {
      this.flushing = this.flushAll().finally(() => {
        this.flushing = null
      })
      return this.flushing
    }
    // One at a time. Whoever asks while one runs shares the next one, which includes their lines.
    this.flushingNext ??= this.flushing.then(() => {
      this.flushingNext = null
      return this.flush()
    })
    return this.flushingNext
  }

  /** For shutdown: everything onto the disk, files closed. Hours that are not over stay as they are. */
  async close(): Promise<void> {
    await this.flush()
    for (const file of this.open.values())
      if (file.fd !== null) closeSync(file.fd)
    this.open.clear()
  }

  private fileFor(stream: string, ts: number): OpenFile {
    const hour = hourOf(ts)
    const current = this.open.get(stream)
    if (current?.hour === hour) return current
    // A clock that steps back must not reopen an hour that was already closed.
    if (current && hour < current.hour) return current
    if (current) this.end(current, ts)
    const file = this.start(stream, hour, ts)
    this.open.set(stream, file)
    this.streams.get(stream)?.(hour)
    return file
  }

  private start(stream: string, hour: string, now: number): OpenFile {
    const leftover = this.leftovers.get(stream)
    this.leftovers.delete(stream)
    const path = join(this.options.dir, `${hour}.${stream}.ndjson`)
    const resumed = leftover?.path === path
    // The hour turned between the start and the first line: that file is over.
    if (leftover && !resumed) this.finish(stream, leftover, now)
    const file: OpenFile = {
      stream,
      hour,
      path,
      // Opened when it is first written, so that a full disk cannot stop a line from being taken.
      fd: null,
      resumed,
      size: resumed ? leftover.size : 0,
      lines: resumed ? leftover.lines : 0,
      pending: [],
      pendingBytes: 0,
      writing: false,
      ended: false,
    }
    if (file.lines === 0) {
      const text = writeLine(header(stream, hour, now))
      file.pending.push(text)
      file.pendingBytes += Buffer.byteLength(text)
      file.lines = 1
    }
    return file
  }

  private end(file: OpenFile, now: number): void {
    const text = writeLine({
      t: "end",
      ts: null,
      seenTs: now,
      lines: file.lines,
    })
    file.pending.push(text)
    file.pendingBytes += Buffer.byteLength(text)
    file.lines += 1
    file.ended = true
    this.ending.add(file)
  }

  private async flushAll(): Promise<void> {
    const files = [...this.open.values(), ...this.ending]
    await Promise.all(files.map((file) => this.flushOne(file)))
  }

  private async flushOne(file: OpenFile): Promise<void> {
    if (file.writing) return
    file.writing = true
    try {
      // A new file must be new: nothing that was recorded is ever written over.
      const fd = (file.fd ??= openSync(file.path, file.resumed ? "r+" : "wx+"))
      if (file.pending.length > 0) {
        const count = file.pending.length
        const data = Buffer.from(file.pending.join(""), "utf8")
        // Always at the end of what is known to be good, so a write that failed half way is simply done again.
        // A disk that runs full takes a part without an error. Only the next write fails.
        for (let done = 0; done < data.length;) {
          const rest = data.length - done
          const at = file.size + done
          const { bytesWritten } = await writeAt(fd, data, done, rest, at)
          if (bytesWritten === 0)
            throw new Error(`the disk took nothing more of ${file.path}`)
          done += bytesWritten
        }
        await syncData(fd)
        file.size += data.length
        file.pending.splice(0, count)
        file.pendingBytes -= data.length
      }
      if (file.ended && file.pending.length === 0 && this.ending.delete(file)) {
        closeSync(fd)
        file.fd = null
        const { stream, hour, path } = file
        this.options.onClosed({ stream, hour, path })
      }
    } catch (error) {
      this.options.onError(
        error instanceof Error ? error : new Error(String(error))
      )
    } finally {
      file.writing = false
    }
  }
}

/** The same name in the old hour's file and in the new one, so a reader can tell it is one gap. */
export const restartGapId = (fromTs: number | null, scope = ""): string =>
  `restart-${fromTs ?? "first"}${scope && `-${scope}`}`

const header = (stream: string, hour: string, now: number): Line => ({
  t: "header",
  ts: null,
  seenTs: now,
  format: FORMAT,
  stream,
  hour,
  recorder: RECORDER,
  bookPrices: "yes",
  sealedUntilTs: sealedUntil(hour),
})

function lastLine(text: string | null): Line | null {
  if (text === null) return null
  try {
    return readLine(text)
  } catch {
    return null
  }
}

interface Scan {
  /** The length up to and including the last line break. */
  size: number
  lines: number
  cutBytes: number
  /** The last one that says how far the stream got. Null when the file is empty. */
  lastLine: string | null
}

const LINE_BREAK = 0x0a
/** A line about the clock comes also while a stream is silent, so it does not show that nothing was missed until then. */
const SAYS_NOTHING = '{"t":"clock"'
const TAIL = 64 * 1024

/** Counts the whole lines of a file and finds the last one, without holding the file in memory. */
async function scanFile(path: string): Promise<Scan> {
  let [offset, lines, lastBreak] = [0, 0, -1]
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    for (
      let at = chunk.indexOf(LINE_BREAK);
      at >= 0;
      at = chunk.indexOf(LINE_BREAK, at + 1)
    ) {
      lines += 1
      lastBreak = offset + at
    }
    offset += chunk.length
  }
  const size = lastBreak + 1
  return {
    size,
    lines,
    cutBytes: offset - size,
    lastLine: lines === 0 ? null : await lastOf(path, lastBreak),
  }
}

/** The last telling line before `end`, where a line break stands. Reads back from there. */
async function lastOf(path: string, end: number): Promise<string | null> {
  const handle = await open(path, "r")
  try {
    for (let length = TAIL; ; length *= 4) {
      const from = Math.max(0, end - length)
      const bytes = Buffer.alloc(end - from)
      await handle.read(bytes, 0, bytes.length, from)
      const lines = bytes.toString("utf8").split("\n")
      // The first one may have begun before this piece.
      if (from > 0) lines.shift()
      const last = lines.findLast((line) => !line.startsWith(SAYS_NOTHING))
      if (last !== undefined || from === 0) return last ?? null
    }
  } finally {
    await handle.close()
  }
}
