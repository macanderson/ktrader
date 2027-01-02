/**
 * From a finished hour to two stored copies. Each hour is compressed, entered
 * in its day's manifest and copied to the primary store and to the second copy.
 * A copy counts only after its checksum was read back from the store, and the
 * file on this machine is deleted only when every copy counts.
 *
 * Copying runs beside the recording and never holds it up. A store that is down
 * is tried again later, a little longer each time, while the other one goes on.
 */
import { existsSync } from "node:fs"
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { dirname, join, sep } from "node:path"

import type { Clock } from "@ktrader/live/clock"

import {
  DAY,
  dayOf,
  dayStart,
  fileName,
  FORMAT,
  manifestName,
  MINUTE,
  parseName,
  RECORDER,
  ROOT,
  SEAL_RULE,
  SEALED_DAYS,
  sealedUntilOf,
  SECOND,
} from "./format"
import type { ClosedHour } from "./journal"
import { reasonOf, sentence } from "./log"
import type { Log } from "./log"
import { countHour, packHour } from "./pack"
import type { HourStats } from "./pack"
import { fileChecksum, syncFile } from "./stores"
import type { FileStore } from "./stores"

export type Copy = "primary" | "second"
const COPIES: readonly Copy[] = ["primary", "second"]

export interface FileEntry {
  /** What it is stored as, in both stores. */
  name: string
  kind: "hour" | "nightly"
  stream?: string
  hour?: string
  bytes: number
  sha256: string
  /** From when it may be read. Until then it is sealed. */
  sealedUntil: string
  stats?: HourStats
  /** True once the copy was read back from that store and had this checksum. */
  copies: Record<Copy, boolean>
}

/** Everything stored for one day (UTC). */
export interface Manifest {
  format: number
  day: string
  recorder: string
  seal: { days: number; rule: string }
  updatedTs: number
  files: FileEntry[]
}

export interface ArchiveOptions {
  /** Finished files wait here, laid out exactly as in the stores. */
  dir: string
  primary: FileStore
  /** Null when the owner chose to keep one copy only. */
  second: FileStore | null
  clock: Clock
  /** 0 to 1. Spreads retries out. */
  random: () => number
  log: Log
  /** Manifests stay on this machine this long. The stores keep theirs. */
  keepDays?: number
}

export interface ArchiveStatus {
  /** Files that are not yet in a store, by store. */
  waiting: Record<Copy, number>
  /** Hours that are over but not yet compressed. */
  unpacked: number
  /** What is wrong, one sentence each. */
  problems: string[]
}

const FIRST_RETRY = 2 * SECOND
const LONGEST_RETRY = 5 * MINUTE
const PACK_RETRY = 30 * SECOND

export const parseManifest = (body: Uint8Array | string): Manifest =>
  JSON.parse(
    typeof body === "string" ? body : new TextDecoder().decode(body)
  ) as Manifest

const byName = (a: FileEntry, b: FileEntry): number =>
  a.name < b.name ? -1 : 1

const newManifest = (day: string): Manifest => ({
  format: FORMAT,
  day,
  recorder: RECORDER,
  seal: { days: SEALED_DAYS, rule: SEAL_RULE },
  updatedTs: 0,
  files: [],
})

export class Archive {
  private readonly stores: Record<Copy, FileStore | null>
  /** Manifests with work left in them, by day. The others are read from disk when needed. */
  private readonly manifests = new Map<string, Manifest>()
  /** Names that still have to reach a store. */
  private readonly todo: Record<Copy, Set<string>> = {
    primary: new Set(),
    second: new Set(),
  }
  /** Days whose manifest changed since a store last got it. */
  private readonly stale: Record<Copy, Set<string>> = {
    primary: new Set(),
    second: new Set(),
  }
  /** Names whose last try failed, the one that waits longest first. They go last. */
  private readonly behind: Record<Copy, Set<string>> = {
    primary: new Set(),
    second: new Set(),
  }
  private readonly failures: Record<Copy, number> = { primary: 0, second: 0 }
  private readonly trouble: Record<Copy, string | null> = {
    primary: null,
    second: null,
  }
  private readonly shipping: Record<Copy, Promise<void> | null> = {
    primary: null,
    second: null,
  }
  private readonly retries: Record<Copy, (() => void) | null> = {
    primary: null,
    second: null,
  }
  private readonly unpacked = new Map<string, ClosedHour>()
  private packTrouble: string | null = null
  private cancelPackRetry: (() => void) | null = null
  /** Compressing and every change to a manifest happen one after the other. */
  private line: Promise<void> = Promise.resolve()
  private stopped = false

  private constructor(private readonly options: ArchiveOptions) {
    this.stores = { primary: options.primary, second: options.second }
  }

  /** Opens the folder and picks up the copying where an earlier process stopped. */
  static async open(options: ArchiveOptions): Promise<Archive> {
    const archive = new Archive(options)
    await archive.load()
    for (const copy of COPIES) archive.kick(copy)
    return archive
  }

  /** Takes a finished hour. Returns at once. */
  add(closed: ClosedHour): void {
    this.unpacked.set(closed.path, closed)
    this.line = this.line.then(() => this.pack(closed))
  }

  /** Takes a file that already lies in the folder under its stored name, such as what the nightly check fetched. */
  addFile(name: string): Promise<void> {
    const parsed = parseName(name)
    if (!parsed) throw new Error(`not a stored name: ${name}`)
    const work = this.line.then(async () => {
      const path = join(this.options.dir, name)
      const entry: FileEntry = {
        name,
        kind: "nightly",
        bytes: (await stat(path)).size,
        sha256: await fileChecksum(path),
        sealedUntil: new Date(sealedUntilOf(name) ?? 0).toISOString(),
        copies: { primary: false, second: false },
      }
      await this.enter(parsed.day, entry)
    })
    this.line = work.catch(() => undefined)
    return work
  }

  /** A day's manifest as it is on this machine. Null when nothing was stored for that day. */
  async manifest(day: string): Promise<Manifest | null> {
    return this.manifests.get(day) ?? (await this.readManifest(day))
  }

  status(): ArchiveStatus {
    const problems = COPIES.flatMap((copy) => {
      const store = this.stores[copy]
      const trouble = this.trouble[copy]
      return store && trouble !== null
        ? [
            `Copying to the ${store.label} fails: ${sentence(trouble)} Trying again.`,
          ]
        : []
    })
    if (this.packTrouble !== null)
      problems.push(
        `A finished hour cannot be compressed: ${sentence(this.packTrouble)} Trying again.`
      )
    return {
      waiting: {
        primary: this.todo.primary.size,
        second: this.stores.second ? this.todo.second.size : 0,
      },
      unpacked: this.unpacked.size,
      problems,
    }
  }

  /** How many things are held in memory, for the memory check. */
  get held(): number {
    return (
      this.manifests.size +
      this.unpacked.size +
      COPIES.reduce(
        (sum, copy) => sum + this.todo[copy].size + this.stale[copy].size,
        0
      )
    )
  }

  /** Resolves when nothing is being compressed or copied. Work that waits for a retry does not count. */
  async settled(): Promise<void> {
    for (;;) {
      const before = this.work()
      for (const work of before) await work
      if (this.work().every((work, i) => work === before[i])) return
    }
  }

  private work(): (Promise<void> | null)[] {
    return [this.line, this.shipping.primary, this.shipping.second]
  }

  /** The oldest day with a manifest on this machine. Null when nothing was ever stored. */
  async firstDay(): Promise<string | null> {
    return (await this.days())[0] ?? null
  }

  /** Lets running work finish and starts nothing new. */
  async stop(): Promise<void> {
    this.stopped = true
    this.cancelPackRetry?.()
    for (const copy of COPIES) this.retries[copy]?.()
    await this.settled()
  }

  /** Deletes manifests on this machine that are older than `keepDays`. */
  async prune(now: number): Promise<void> {
    const oldest = now - (this.options.keepDays ?? 45) * DAY
    for (const day of await this.days()) {
      if (dayStart(day) >= oldest || this.manifests.has(day)) continue
      await rm(join(this.options.dir, ROOT, day), {
        recursive: true,
        force: true,
      })
    }
  }

  private pathOf(name: string): string {
    return join(this.options.dir, name)
  }

  private async days(): Promise<string[]> {
    const found = await readdir(join(this.options.dir, ROOT)).catch(
      () => [] as string[]
    )
    return found.filter((day) => !Number.isNaN(dayStart(day))).sort()
  }

  private async load(): Promise<void> {
    for (const day of await this.days()) {
      const folder = join(this.options.dir, ROOT, day)
      // Half-written files of a process that died.
      for (const name of await readdir(folder, { recursive: true }))
        if (name.endsWith(".tmp")) await rm(join(folder, name), { force: true })
      let manifest = await this.readManifest(day)
      if (!manifest && existsSync(this.pathOf(manifestName(day)))) {
        manifest = await this.rebuild(day)
        this.manifests.set(day, manifest)
        await this.save(manifest)
      }
      if (!manifest) continue
      this.manifests.set(day, manifest)
      for (const entry of manifest.files) this.plan(entry)
      // Its last version may never have reached the stores.
      this.markStale(day)
    }
  }

  private async readManifest(day: string): Promise<Manifest | null> {
    try {
      return parseManifest(await readFile(this.pathOf(manifestName(day))))
    } catch {
      return null
    }
  }

  /**
   * Makes a day's list again after a power cut damaged it: from the copy in a
   * store, and from the files that still wait here. Without it the next hour
   * would begin a new list, and the files that wait would never be copied.
   */
  private async rebuild(day: string): Promise<Manifest> {
    let stored: Manifest | null = null
    for (const copy of COPIES) {
      try {
        const body = await this.stores[copy]?.read(manifestName(day))
        const found = body ? parseManifest(body) : null
        if (found && found.updatedTs > (stored?.updatedTs ?? -Infinity))
          stored = found
      } catch {
        // The other store may have it.
      }
    }
    const manifest = stored ?? newManifest(day)
    const folder = join(this.options.dir, ROOT, day)
    for (const file of await readdir(folder, { recursive: true })) {
      const name = `${ROOT}/${day}/${file.replaceAll(sep, "/")}`
      const parsed = parseName(name)
      if (!parsed || name === manifestName(day)) continue
      const path = this.pathOf(name)
      if (!(await stat(path)).isFile()) continue
      const sha256 = await fileChecksum(path)
      const known = manifest.files.find((entry) => entry.name === name)
      if (known?.sha256 === sha256) continue
      const { hour, stream } = parsed
      const isHour = hour !== null && stream !== null
      // A file that cannot be counted is still worth a copy.
      const stats = isHour
        ? await countHour(path, hour).catch(() => null)
        : null
      manifest.files = [
        ...manifest.files.filter((entry) => entry.name !== name),
        {
          name,
          kind: isHour ? "hour" : "nightly",
          ...(isHour && { stream, hour }),
          bytes: (await stat(path)).size,
          sha256,
          sealedUntil: new Date(sealedUntilOf(name) ?? 0).toISOString(),
          ...(stats && { stats }),
          copies: { primary: false, second: false },
        },
      ]
    }
    manifest.files.sort(byName)
    this.options.log(
      "warn",
      stored
        ? `The list of the files of ${day} was damaged. It was made again from a stored copy and from the files that wait here.`
        : `The list of the files of ${day} was damaged, and no store has a copy of it. It was made again from the files that wait here.`
    )
    return manifest
  }

  private plan(entry: FileEntry): void {
    for (const copy of COPIES)
      if (this.stores[copy] && !entry.copies[copy])
        this.todo[copy].add(entry.name)
  }

  private isDone(entry: FileEntry): boolean {
    return COPIES.every((copy) => !this.stores[copy] || entry.copies[copy])
  }

  private async pack(closed: ClosedHour): Promise<void> {
    const { stream, hour, path } = closed
    try {
      const name = fileName(stream, hour)
      const packed = await packHour(path, this.pathOf(name), hour)
      await this.enter(dayOf(hour), {
        name,
        kind: "hour",
        stream,
        hour,
        bytes: packed.bytes,
        sha256: packed.sha256,
        sealedUntil: new Date(sealedUntilOf(name) ?? 0).toISOString(),
        stats: packed.stats,
        copies: { primary: false, second: false },
      })
      // Only now is the plain file no longer needed.
      await rm(path, { force: true })
      this.unpacked.delete(path)
      this.packTrouble = null
    } catch (error) {
      this.packTrouble = reasonOf(error)
      this.options.log(
        "error",
        `The hour ${hour} of ${stream} could not be compressed: ${sentence(reasonOf(error))} It stays on disk and is tried again.`
      )
      if (this.stopped) return
      this.cancelPackRetry = this.options.clock.after(PACK_RETRY, () => {
        if (!this.stopped && this.unpacked.has(path)) this.add(closed)
      })
    }
  }

  /** Puts an entry into its day's manifest, in place of an older one with the same name. */
  private async enter(day: string, entry: FileEntry): Promise<void> {
    const manifest = (await this.manifest(day)) ?? newManifest(day)
    manifest.files = [
      ...manifest.files.filter(({ name }) => name !== entry.name),
      entry,
    ].sort(byName)
    this.manifests.set(day, manifest)
    await this.save(manifest)
    this.plan(entry)
    for (const copy of COPIES) this.kick(copy)
  }

  private async save(manifest: Manifest): Promise<void> {
    manifest.updatedTs = this.options.clock.now()
    const path = this.pathOf(manifestName(manifest.day))
    await mkdir(dirname(path), { recursive: true })
    await writeFile(`${path}.tmp`, JSON.stringify(manifest))
    // Without this a power cut can leave an empty file under the final name.
    await syncFile(`${path}.tmp`)
    await rename(`${path}.tmp`, path)
    this.markStale(manifest.day)
  }

  private markStale(day: string): void {
    for (const copy of COPIES) if (this.stores[copy]) this.stale[copy].add(day)
  }

  private kick(copy: Copy): void {
    if (this.stopped || this.shipping[copy] || this.retries[copy]) return
    const store = this.stores[copy]
    if (!store) return
    if (this.todo[copy].size === 0 && this.stale[copy].size === 0) return
    this.shipping[copy] = this.ship(copy, store).finally(() => {
      this.shipping[copy] = null
      // Work that came in while this pass was running.
      if (this.failures[copy] === 0) this.kick(copy)
    })
  }

  /**
   * One pass over all that a store lacks. It ends at its first error, so that a
   * store that is down is asked once and not for every file. What failed goes
   * behind everything else in the next pass, so that one file that can never be
   * copied holds up no other.
   */
  private async ship(copy: Copy, store: FileStore): Promise<void> {
    const { log, clock, random } = this.options
    const behind = this.behind[copy]
    const send = async (name: string): Promise<void> => {
      try {
        const day = parseName(name)?.day ?? ""
        if (name === manifestName(day))
          await this.sendManifest(copy, store, day)
        else await this.copyOne(copy, store, name)
        behind.delete(name)
      } catch (error) {
        behind.delete(name)
        behind.add(name)
        throw error
      }
    }
    try {
      const late = [...behind]
      for (const name of [...this.todo[copy]].sort()) {
        if (this.stopped) return
        if (!behind.has(name)) await send(name)
      }
      for (const day of [...this.stale[copy]].sort()) {
        if (this.stopped) return
        if (!behind.has(manifestName(day))) await send(manifestName(day))
      }
      for (const name of late) {
        if (this.stopped) return
        await send(name)
      }
      if (this.failures[copy] > 0)
        log("info", `Copying to the ${store.label} works again.`)
      this.failures[copy] = 0
      this.trouble[copy] = null
    } catch (error) {
      this.failures[copy] += 1
      this.trouble[copy] = reasonOf(error)
      const longest = Math.min(
        LONGEST_RETRY,
        FIRST_RETRY * 2 ** Math.min(this.failures[copy] - 1, 16)
      )
      const pause = longest * (0.5 + random() / 2)
      log(
        "warn",
        `Copying to the ${store.label} failed: ${sentence(reasonOf(error))} Trying again in ${Math.round(pause / SECOND)} seconds. The recording goes on.`
      )
      this.retries[copy] = clock.after(pause, () => {
        this.retries[copy] = null
        this.kick(copy)
      })
    }
  }

  private async sendManifest(
    copy: Copy,
    store: FileStore,
    day: string
  ): Promise<void> {
    // Taken off the list first: a change made while it travels puts it back.
    this.stale[copy].delete(day)
    try {
      await store.putFile(manifestName(day), this.pathOf(manifestName(day)))
    } catch (error) {
      this.stale[copy].add(day)
      throw error
    }
    this.forget(day)
  }

  private async copyOne(
    copy: Copy,
    store: FileStore,
    name: string
  ): Promise<void> {
    const day = parseName(name)?.day ?? ""
    const entry = (await this.manifest(day))?.files.find(
      (file) => file.name === name
    )
    if (!entry || entry.copies[copy]) {
      this.todo[copy].delete(name)
      return
    }
    const path = this.pathOf(name)
    const isHere = existsSync(path)
    if (isHere) await store.putFile(name, path)
    else await this.copyAcross(copy, store, entry)
    let stored = await store.checksum(name)
    // The file was damaged on this machine after the other store got it whole. A file that is whole here was damaged on its way.
    if (
      isHere &&
      stored !== entry.sha256 &&
      this.otherWith(copy, entry) &&
      (await fileChecksum(path)) !== entry.sha256
    ) {
      await this.copyAcross(copy, store, entry)
      stored = await store.checksum(name)
    }
    if (stored !== entry.sha256)
      throw new Error(
        `${name} reads back from the ${store.label} with another checksum.`
      )
    // The pass above may have taken a while. Change the entry as it is now.
    const change = this.line.then(async () => {
      const manifest = await this.manifest(day)
      const current = manifest?.files.find((file) => file.name === name)
      if (!manifest || current?.sha256 !== entry.sha256) return
      current.copies[copy] = true
      this.manifests.set(day, manifest)
      await this.save(manifest)
      this.todo[copy].delete(name)
      if (this.isDone(current)) await rm(path, { force: true })
    })
    this.line = change.catch(() => undefined)
    await change
    for (const other of COPIES) if (other !== copy) this.kick(other)
  }

  /** The other store, if it has the file. */
  private otherWith(copy: Copy, entry: FileEntry): FileStore | null {
    const other = COPIES.find((one) => one !== copy && entry.copies[one])
    return (other && this.stores[other]) ?? null
  }

  /** The file is gone from this machine, or damaged. Take it from the other store, if that one has it. */
  private async copyAcross(
    copy: Copy,
    store: FileStore,
    entry: FileEntry
  ): Promise<void> {
    const body = (await this.otherWith(copy, entry)?.read(entry.name)) ?? null
    if (!body)
      throw new Error(
        `${entry.name} is no longer on this machine and in no other store.`
      )
    await store.put(entry.name, body)
  }

  /** A day with nothing left to do does not have to stay in memory. */
  private forget(day: string): void {
    const manifest = this.manifests.get(day)
    if (!manifest) return
    const busy =
      COPIES.some((copy) => this.stores[copy] && this.stale[copy].has(day)) ||
      manifest.files.some((entry) => !this.isDone(entry))
    if (!busy) this.manifests.delete(day)
  }
}
