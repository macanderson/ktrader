/**
 * The signal logs of a bot, for the job `bot-records`: which there are, in which one the job is, and
 * their lines from there on.
 *
 * A bot can have several. When its log was changed under it, the bot puts the files aside into
 * `signals-<time>/` and begins a new log at line 1 (`docs/bot.md`, "When the log was changed under the
 * bot"). So the number of a line does not say which line it is. `Place` says which log it is of, by the
 * moment at which the log before it was put aside. A log that was replaced without being put aside, by
 * hand for example, is told by its last copied line and its first one: `isStillHere`.
 */
import { createHash } from "node:crypto"

import type { SignalEntry, SignalHead, SignalLine } from "@ktrader/core"
import {
  botFolder,
  botIdOf,
  type BotOwner,
  type DocumentStore,
  isSignalEntry,
  readSignalLines,
  withoutRuns,
} from "@ktrader/db"

/** Lines before the first new one. A price is noted up to five minutes after its signal, and an order rests for longer. */
const BEFORE = 1_000
const HOUR = 3_600_000
/** How often the logs are read again when files were put aside meanwhile. */
const TRIES = 3

export const hourOf = (ts: number): number => Math.floor(ts / HOUR) * HOUR

/** One record, with what its line says of it before `msg`. */
export interface Kept {
  ts: number
  type: "signal_log" | "turn" | "frame" | "study"
  bot: string
  /** Empty when nobody can tell. */
  run: string
  ticker: string
  /** Its number in the signal log. */
  seq?: number
  msg: unknown
}

/** What is known of a log that was read, to tell later whether it still stands there. */
export interface Spot {
  /** The moment at which the log before this one was put aside. 0: this is the first one. */
  after: number
  /** The hash of its line 1. Null while nobody could read that line. */
  first: string | null
  /** The last line of it that was read. Null when none was. */
  last: SignalHead | null
}

export const isHead = (value: unknown): value is SignalHead =>
  typeof value === "object" &&
  value !== null &&
  "seq" in value &&
  Number.isSafeInteger(value.seq) &&
  "hash" in value &&
  typeof value.hash === "string"

/** Which log a line number is of. */
export interface Place extends Spot {
  /** The logs after it that were read as well, oldest first. They begin in an hour that is not settled. */
  later: Spot[]
  /** The newest moment at which a log was put aside that a report has named already. */
  named: number
}

/** A log that came to its end. The next one begins at line 1. */
export interface NewLog {
  bot: string
  /** The folder with the old log. Null when it is nowhere: what was not copied of it is lost. */
  old: string | null
}

export interface BotLines {
  bot: string
  /**
   * `hour` is whose file it goes into: that of its time, and never one before that of the line before
   * it. So a line that was written late is in one file, and the logs are in their own order.
   */
  lines: { hour: number; kept: Kept }[]
  /** Lines that are no lines. */
  damaged: number
  /** `markOf` every line that was read, also of those that are left out. Older lines are not in it. */
  read: Set<string>
  /** `markOf` every line of all its logs. It reads them whole, the first time it is asked. */
  all: () => Promise<Set<string>>
  newLogs: NewLog[]
  /** Where the next run begins when every hour before `from` is settled. */
  goesOnAt: (from: number) => { next: number; place: Place }
}

const signalsFolder = (owner: BotOwner): string => `${botFolder(owner)}signals/`
/** The bot names it: `oldSignalsFolder` in `apps/bot/src/signal-chain.ts`. */
const oldFolder = (owner: BotOwner, ts: number): string =>
  `${botFolder(owner)}signals-${ts}/`

interface OneLog {
  after: number
  /** Its files, under the names that the files of the log have that the bot writes. */
  store: DocumentStore
}

async function namesIn(
  store: DocumentStore,
  prefix: string
): Promise<string[]> {
  const names: string[] = []
  let next: string | null = null
  do {
    const page = await store.list(prefix, next)
    names.push(...page.documents.map(({ name }) => name))
    next = page.next
  } while (next !== null)
  return names
}

/** When logs were put aside, oldest first. */
async function timesAside(
  store: DocumentStore,
  owner: BotOwner
): Promise<number[]> {
  const prefix = `${botFolder(owner)}signals-`
  const times = (await namesIn(store, prefix)).flatMap((name) => {
    const ts = /^(\d+)\//.exec(name.slice(prefix.length))?.[1]
    return ts === undefined ? [] : [Number(ts)]
  })
  return [...new Set(times)].sort((a, b) => a - b)
}

/**
 * The store as it would be if the files in `folders` were those of `signals/`, to read only. Of a log
 * that is being put aside a file is in its old folder, in the new one or in both: give both, the new one first.
 */
function storeOf(
  store: DocumentStore,
  owner: BotOwner,
  folders: readonly string[]
): DocumentStore {
  const shown = signalsFolder(owner)
  const refuse = () =>
    Promise.reject(new Error("A signal log that was put aside is only read."))
  // A file that goes between two looks is in the first folder by then.
  const looks = folders.length > 1 ? [...folders, ...folders] : folders
  return {
    kind: store.kind,
    async read(name) {
      for (const folder of looks) {
        const found = await store.read(folder + name.slice(shown.length))
        if (found) return found
      }
      return null
    },
    async list(prefix) {
      const names = new Set<string>()
      for (const folder of folders)
        for (const name of await namesIn(store, folder))
          names.add(shown + name.slice(folder.length))
      return {
        documents: [...names]
          .filter((name) => name.startsWith(prefix))
          .sort()
          .map((name) => ({ name, etag: "" })),
        next: null,
      }
    },
    ...{ write: refuse, compareAndSwap: refuse, remove: refuse },
  }
}

const lineAt = async (
  store: DocumentStore,
  owner: BotOwner,
  seq: number
): Promise<unknown> => (await readSignalLines(store, owner, seq, seq))[0]

const lineOne = (store: DocumentStore, owner: BotOwner): Promise<unknown> =>
  lineAt(store, owner, 1)

/** Whether the line that `head` names is in the log. */
const holds = async (
  store: DocumentStore,
  owner: BotOwner,
  head: SignalHead
): Promise<boolean> => {
  const line = await lineAt(store, owner, head.seq)
  return isSignalEntry(line) && line.hash === head.hash
}

const firstHash = async (
  store: DocumentStore,
  owner: BotOwner
): Promise<string | null> => {
  const line = await lineOne(store, owner)
  return isSignalEntry(line) ? line.hash : null
}

/**
 * Whether `signals/` still holds files of the log that is being put aside into `aside`. The bot moves
 * the small files first and those of whole months after them, and the new log begins once all are gone.
 */
async function isBeingMoved(
  store: DocumentStore,
  owner: BotOwner,
  aside: DocumentStore
): Promise<boolean> {
  const folder = signalsFolder(owner)
  const files = (await namesIn(store, folder))
    .map((name) => name.slice(folder.length))
    .filter((name) => /\.jsonl(\.gz)?$/.test(name))
  if (files.length === 0) return false
  const begins = files.filter((name) => /^(months\/.{7}-)?0{9}1\b/.test(name))
  if (begins.length === 0) return true
  const [here, there] = [
    await lineOne(store, owner),
    await lineOne(aside, owner),
  ]
  return there === undefined
    ? begins.every((name) => name.startsWith("months/"))
    : JSON.stringify(here) === JSON.stringify(there)
}

/** All logs of a bot, oldest first. `inNewest`: the job was in the newest one already, so that one has begun. */
async function logsOf(
  store: DocumentStore,
  owner: BotOwner,
  times: readonly number[],
  inNewest: boolean
): Promise<OneLog[]> {
  const old = times.map((ts, at) => ({
    after: times[at - 1] ?? 0,
    store: storeOf(store, owner, [oldFolder(owner, ts)]),
  }))
  const newest = old.at(-1)
  const ts = times.at(-1) ?? 0
  if (newest && !inNewest && (await isBeingMoved(store, owner, newest.store))) {
    const folders = [oldFolder(owner, ts), signalsFolder(owner)]
    return [
      ...old.slice(0, -1),
      { ...newest, store: storeOf(store, owner, folders) },
    ]
  }
  return [...old, { after: ts, store }]
}

/** The time of the first line of a bot's first log. Null when there is none. */
export async function firstLineTs(
  store: DocumentStore,
  owner: BotOwner
): Promise<number | null> {
  const [log] = await logsOf(
    store,
    owner,
    await timesAside(store, owner),
    false
  )
  const line = log && (await lineOne(log.store, owner))
  return isSignalEntry(line) ? line.line.ts : null
}

/** To know a line again wherever it stands. Not its own `hash`: that stays when somebody changes the line. */
export const markOf = (msg: unknown): string =>
  createHash("sha256").update(JSON.stringify(msg)).digest("base64")

export interface From {
  /** The first line that is not copied into a settled hour. */
  next: number
  /** The log that it is in. Missing until the job has been there once: then it begins with the first one. */
  place: Place | undefined
  /** The first hour that is not settled. No line goes into one before it. */
  from: number
}

/** The lines of a bot's logs from `From` on, without those of the runs in `gone`. */
export async function readLogs(
  store: DocumentStore,
  owner: BotOwner,
  saved: From,
  gone: readonly string[]
): Promise<BotLines> {
  const after = saved.place?.after
  const { found, newest } = await withLogs(store, owner, after, (logs) =>
    linesOfAll(logs, owner, saved, gone)
  )
  let all: Promise<Set<string>> | undefined
  return {
    ...found,
    all: () =>
      (all ??= withLogs(store, owner, newest, async (logs) => {
        const marks = new Set<string>()
        for (const log of logs)
          for (const line of await readSignalLines(log.store, owner))
            marks.add(markOf(line))
        return marks
      }).then(({ found }) => found)),
  }
}

/**
 * What `read` finds in all logs of a bot, oldest first. `after` is the `Spot.after` of a log that the job
 * was in already. When a log is put aside meanwhile, it reads again: lines can be missing that are in a folder by now.
 */
async function withLogs<Found>(
  store: DocumentStore,
  owner: BotOwner,
  after: number | undefined,
  read: (logs: readonly OneLog[]) => Promise<Found>
): Promise<{ found: Found; newest: number }> {
  for (let tries = 0; tries < TRIES; tries++) {
    const times = await timesAside(store, owner)
    const inNewest = after !== undefined && after >= (times.at(-1) ?? 0)
    const logs = await logsOf(store, owner, times, inNewest)
    const found = await read(logs)
    if (String(await timesAside(store, owner)) === String(times))
      return { found, newest: logs.at(-1)?.after ?? 0 }
  }
  throw new Error(
    `The signal log of the bot ${botIdOf(owner)} was put aside while it was read.`
  )
}

/** Whether the log of `spot` is the one that stands here now. */
async function isStillHere(
  { store }: OneLog,
  owner: BotOwner,
  { first, last }: Spot
): Promise<boolean> {
  if (last === null || (await holds(store, owner, last))) return true
  // Only its last line was changed, or the files are gone and no new log has begun.
  const now = await firstHash(store, owner)
  return now === null || now === first
}

async function linesOfAll(
  logs: readonly OneLog[],
  owner: BotOwner,
  { next, place, from }: From,
  gone: readonly string[]
): Promise<Omit<BotLines, "all">> {
  const bot = botIdOf(owner)
  const named = Math.max(place?.named ?? 0, logs.at(-1)?.after ?? 0)
  const newLogs: NewLog[] = logs
    .filter(({ after }) => after > (place?.named ?? 0))
    .map(({ after }) => ({ bot, old: oldFolder(owner, after) }))
  const found: (BotLines["lines"][number] & { seq: number; log: LogRead })[] =
    []
  const read = new Set<string>()
  const logsRead: LogRead[] = []
  let damaged = 0
  let hour = from
  const spots: Spot[] = place ? [place, ...place.later] : []
  /** Where the log of a spot is: the first one that was put aside after it began. So a folder that somebody removed shifts nothing. */
  const indexOf = ({ after }: Spot): number =>
    logs.findIndex((_, at) => (logs[at + 1]?.after ?? Infinity) > after)
  const start = place ? indexOf(place) : 0
  for (const [at, one] of logs.entries()) {
    if (at < start) continue
    /** The log that was here the last time, when it still is. */
    let here: Spot | undefined
    for (const spot of spots.filter((spot) => indexOf(spot) === at)) {
      if (await isStillHere(one, owner, spot)) {
        here = spot
        break
      }
      newLogs.push({ bot, old: null })
    }
    const first = here && here === place ? next : 1
    const lines = await readSignalLines(one.store, owner, first - BEFORE)
    const log = await readLog(
      one,
      logs[at - 1],
      owner,
      lines,
      first,
      hour,
      gone
    )
    log.first = here?.first ?? (await firstHash(one.store, owner))
    log.last ??= here?.last ?? null
    logsRead.push(log)
    for (const line of lines) read.add(markOf(line))
    damaged += log.damaged
    hour = log.hour
    for (const line of log.lines) found.push({ ...line, log })
  }
  const newest = logsRead.at(-1)
  if (!newest) throw new Error(`The bot ${bot} has no signal log.`)
  const end = { seq: newest.next, log: newest }
  return {
    ...{ bot, lines: found, damaged, read, newLogs },
    goesOnAt(settled) {
      const { seq, log } = found.find((line) => line.hour >= settled) ?? end
      const [spot, ...later] = logsRead
        .slice(logsRead.indexOf(log))
        .map(({ after, first, last }) => ({ after, first, last }))
      return { next: seq, place: { ...(spot ?? log), later, named } }
    },
  }
}

interface LogRead {
  after: number
  first: string | null
  last: SignalHead | null
  lines: { hour: number; seq: number; kept: Kept }[]
  /** The number of the line that comes after them. */
  next: number
  /** The hour of the last one. */
  hour: number
  damaged: number
}

/** What is to be copied of `read`: the lines of a log from number `first` on, and some before it. */
async function readLog(
  { store, after }: OneLog,
  before: OneLog | undefined,
  owner: BotOwner,
  read: readonly unknown[],
  first: number,
  from: number,
  gone: readonly string[]
): Promise<LogRead> {
  const bot = botIdOf(owner)
  const sound = read.filter(isSignalEntry)
  const signals = new Map<number, { run: string; ticker: string }>()
  const note = ({ seq, line }: SignalEntry): void => {
    if (line.kind === "signal")
      signals.set(seq, { run: line.runId, ticker: line.ticker })
  }
  sound.forEach(note)
  /**
   * The signal `seq` of the log before, which `line` speaks of. Null when that log is gone, so that
   * the one before this is an older one: its signal of that number has nothing to do with the line.
   */
  const oldSignalOf = async (line: SignalLine, seq: number) => {
    if (!before) return null
    const old = await lineAt(before.store, owner, seq)
    if (!isSignalEntry(old) || old.line.kind !== "signal") return null
    if ("clientId" in line)
      return old.line.order?.clientId === line.clientId ? old.line : null
    // A price names no order. Then line 1 tells: it says how the log before ended.
    const one = await lineOne(store, owner)
    const end =
      isSignalEntry(one) && "previous" in one.line && one.line.previous
    return isHead(end) && (await holds(before.store, owner, end))
      ? old.line
      : null
  }
  /** What a line belongs to. An order can rest for longer than the lines before it reach back. */
  const aboutOf = async ({ line }: SignalEntry) => {
    if ("runId" in line)
      return { run: line.runId, ticker: "ticker" in line ? line.ticker : "" }
    // The signal is in the log before: `renumbered` in `apps/bot/src/signal-chain.ts`.
    if ("oldSignal" in line && typeof line.oldSignal === "number") {
      const old = await oldSignalOf(line, line.oldSignal)
      return old
        ? { run: old.runId, ticker: old.ticker }
        : { run: "", ticker: "ticker" in line ? line.ticker : "" }
    }
    if (!signals.has(line.signal))
      (await readSignalLines(store, owner, line.signal, line.signal))
        .filter(isSignalEntry)
        .forEach(note)
    return signals.get(line.signal) ?? { run: "", ticker: "" }
  }
  const stays = new Set(withoutRuns(sound, gone))
  const lines: LogRead["lines"] = []
  let damaged = 0
  let last = { seq: Math.max(1, first - BEFORE) - 1, ts: 0 }
  let hour = from
  for (const entry of read) {
    const isSound = isSignalEntry(entry)
    last = isSound
      ? { seq: entry.seq, ts: entry.line.ts }
      : { ...last, seq: last.seq + 1 }
    if (last.seq < first) continue
    hour = Math.max(hour, hourOf(last.ts))
    if (!isSound) damaged++
    else if (!stays.has(entry)) continue
    const about = isSound ? await aboutOf(entry) : { run: "", ticker: "" }
    if (gone.includes(about.run)) continue
    lines.push({
      ...{ hour, seq: last.seq },
      kept: { ...last, type: "signal_log", bot, ...about, msg: entry },
    })
  }
  const end = sound.at(-1)
  return {
    ...{ after, lines, hour, damaged },
    ...{ first: null, next: Math.max(first, last.seq + 1) },
    last: end ? { seq: end.seq, hash: end.hash } : null,
  }
}
