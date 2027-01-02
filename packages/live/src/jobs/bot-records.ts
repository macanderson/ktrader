/**
 * Copies what the bots write down into files that the lake loads: each line of the signal
 * logs (decisions, orders, fills), what became of each turn, the notes for studies and the
 * predictions (both with the type `study`, and their own `kind` tells them apart). The
 * lake (`apps/lake`) turns them into its table `bot_log`, beside the order books of the same moment.
 *
 * One file holds one hour of all bots: `lake/v1/date=<day>/hour=<hour>/stream=bots/<ns>.tsv.zst`
 * in the store, one record a line as `<time in ns>\t<JSON>`. `msg`, the last field, is the record
 * as the bot wrote it. The fields before it say whose it is. A `fill` names only its signal, so the
 * job looks up the market and the run: without them nobody could tell that the market is sealed.
 * The last line of a file counts the others, also in an hour without any.
 *
 * Safe to run at any time and twice: the same records give the same file under the same name. An
 * hour is written once it is over, and again while it is younger than `SETTLED_MS` and has changed.
 * A line of a log that comes later still goes into the first hour that is not settled, so none is lost.
 * A run that was deleted is left out, and taken out of files that hold it already.
 *
 * It only reads what the bots wrote, and no bot reads what it writes.
 */
import { createHash } from "node:crypto"
import { zstdCompressSync, zstdDecompressSync } from "node:zlib"

import type { SignalEntry } from "@ktrader/core"
import { OLD_BOTS } from "@ktrader/core/bots/list"
import {
  botFolder,
  botIdOf,
  type BotOwner,
  type Db,
  type DeletedRun,
  type DocumentStore,
  isOrderOf,
  isSignalEntry,
  jsonDocument,
  listDeletedRuns,
  ownerOfBot,
  readBotList,
  readSignalLines,
  turnHourOf,
  turnsKeptSince,
  type Viewer,
  withoutRuns,
} from "@ktrader/db"

import { sentenceOf } from "./learn"
import type { JobReport, JobTools } from "./report"
import { reportOf } from "./report"

const HOUR = 3_600_000
/** The bot saves a turn within a minute. While the store does not answer it holds lines back for longer. */
const SETTLED_MS = 2 * HOUR
/** Lines before the first new one. A price is noted up to five minutes after its signal, and an order rests for longer. */
const BEFORE = 1_000
/** How long after its end a run can still have lines. */
const LATE_MS = 24 * HOUR
/** To save the hour that is being written. */
const RESERVE_MS = 15_000
/** Documents that are read at the same time. */
const AT_ONCE = 8

export interface BotRecordsRequest extends JobTools {
  /** Whose bots these are. */
  viewer: Viewer
  openDb: () => Promise<Db | null>
}

export interface BotRecordsDid {
  state: "up_to_date" | "behind" | "no_file_storage" | "no_database" | "failed"
  /** Hours whose file was written, oldest first: "2027-01-01T15". */
  written: string[]
  /** Records in those files. */
  lines: number
  /** Lines of a signal log that are no lines. They are copied as they are. */
  damaged: number
  /** Older files that a deleted run was taken out of. */
  cleared: number
  problem: string | null
}

interface Copied {
  version: 1
  /** The first hour that is not settled. */
  from: number
  /** By bot: the number of its first line that lies in no settled hour. */
  next: Record<string, number>
  /** By hour that is not settled: the hash of its text. */
  written: Record<string, string>
  /** The deleted runs that are in no file any more. */
  cleared: string[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Null for a damaged one. The job then begins at the first record again, which gives the same files. */
const copiedDocument = jsonDocument<Copied>("lake/bots.json", (saved) =>
  isRecord(saved) &&
  saved.version === 1 &&
  Number.isSafeInteger(saved.from) &&
  isRecord(saved.next) &&
  isRecord(saved.written) &&
  Array.isArray(saved.cleared)
    ? (saved as unknown as Copied)
    : null
)

const hourOf = (ts: number): number => Math.floor(ts / HOUR) * HOUR
const nameOfHour = (hour: number): string =>
  new Date(hour).toISOString().slice(0, 13)

/** `stream` has no dash and no second word: `apps/lake/sources.go` names it. */
export const botRecordsFile = (hour: number): string => {
  const [day, of] = nameOfHour(hour).split("T")
  return `lake/v1/date=${day}/hour=${of}/stream=bots/${hour}000000.tsv.zst`
}

/** One record, with what its line says of it before `msg`. */
interface Kept {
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

const lineOf = ({ ts, type, bot, run, ticker, seq, msg }: Kept): string =>
  `${ts}000000\t${JSON.stringify({ type, bot, run, ticker, seq, msg })}`

/** The text of a file. The note at its end is of the form of every recorder's own notes: `apps/lake/sql/notes.sql`. */
const textOf = (hour: number, lines: readonly string[]): string =>
  [
    ...lines,
    `${hour + HOUR - 1}000000\t${JSON.stringify({ type: "tape", event: "copied", stream: "bots", lines: lines.length })}`,
    "",
  ].join("\n")

const writeText = (store: DocumentStore, hour: number, text: string) =>
  store.write(botRecordsFile(hour), zstdCompressSync(text))

export async function runBotRecords(
  request: BotRecordsRequest
): Promise<JobReport<BotRecordsDid>> {
  const { store, clock, viewer } = request
  const startedTs = clock.now()
  const did: BotRecordsDid = {
    ...{ state: "up_to_date", written: [], lines: 0 },
    ...{ damaged: 0, cleared: 0, problem: null },
  }
  const done = (left: string | null = null) =>
    reportOf("bot-records", request, startedTs, {
      did,
      left,
      missing: did.state === "no_database" ? ["database"] : [],
      failed:
        did.problem === null
          ? null
          : `The records of the bots could not be copied for the lake. ${did.problem}`,
    })
  if (store.kind === "memory") {
    did.state = "no_file_storage"
    return done(
      "The records of the bots need file storage. Nothing was copied."
    )
  }
  try {
    const db = await request.openDb()
    if (!db) {
      did.state = "no_database"
      // Without it nobody knows which runs were deleted, and a copy would bring them back.
      return done("There is no database to ask which runs were deleted.")
    }
    const deleted = await listDeletedRuns(db, viewer)
    const list = await readBotList(store, viewer)
    if (!list) throw new Error("The list of the bots is damaged.")
    const bots = (list.bots.length > 0 ? list.bots : OLD_BOTS).map((bot) =>
      ownerOfBot(viewer, bot)
    )
    const { value: saved, etag } = await copiedDocument.load(store)
    const before = saved ?? (await atTheStart(store, bots, startedTs))
    did.cleared = await clear(store, before, deleted)
    const gone = deleted.map(({ runId }) => runId)
    const logs = await inTurns(bots, (bot) =>
      readLog(store, bot, before.next[botIdOf(bot)] ?? 1, before.from, gone)
    )
    did.damaged = logs.reduce((sum, log) => sum + log.damaged, 0)

    const now = hourOf(startedTs)
    const hashes = { ...before.written }
    let hour = before.from
    for (; hour < now; hour += HOUR) {
      if (clock.now() > request.deadline - RESERVE_MS) break
      const kept = logs.flatMap(({ lines }) =>
        lines.filter((line) => line.hour === hour).map(({ kept }) => kept)
      )
      const others = await inTurns(bots, (bot) =>
        readHour(store, bot, hour, gone)
      )
      const lines = [...kept, ...others.flat()].map(lineOf)
      const text = textOf(hour, lines)
      const hash = createHash("sha256").update(text).digest("hex").slice(0, 16)
      if (hashes[hour] === hash) continue
      await writeText(store, hour, text)
      hashes[hour] = hash
      did.written.push(nameOfHour(hour))
      did.lines += lines.length
    }
    const from = Math.max(before.from, Math.min(hour, now - SETTLED_MS))
    await copiedDocument.replace(
      store,
      {
        version: 1,
        from,
        next: Object.fromEntries(
          logs.map(({ bot, next, lines }) => [
            bot,
            lines.find((line) => line.hour >= from)?.kept.seq ?? next,
          ])
        ),
        written: Object.fromEntries(
          Object.entries(hashes).filter(([at]) => Number(at) >= from)
        ),
        cleared: gone,
      },
      etag
    )
    if (hour >= now) return done()
    did.state = "behind"
    return done(
      `The time was over. The next run goes on with ${nameOfHour(hour)}.`
    )
  } catch (error) {
    did.state = "failed"
    did.problem = sentenceOf(error)
    return done()
  }
}

/** `AT_ONCE` of them at a time, and the answers in order. */
async function inTurns<A, B>(
  all: readonly A[],
  ask: (one: A) => Promise<B>
): Promise<B[]> {
  const answers: B[] = []
  for (let at = 0; at < all.length; at += AT_ONCE)
    answers.push(...(await Promise.all(all.slice(at, at + AT_ONCE).map(ask))))
  return answers
}

/** Nothing was copied yet: the hour of the first record of any bot. */
async function atTheStart(
  store: DocumentStore,
  bots: readonly BotOwner[],
  now: number
): Promise<Copied> {
  const firsts = await inTurns(bots, async (bot) => {
    const [line] = await readSignalLines(store, bot, 1, 1)
    const turns = await turnsKeptSince(store, bot)
    return [
      ...(isSignalEntry(line) ? [hourOf(line.line.ts)] : []),
      // It gives the end of the first hour.
      ...(turns === null ? [] : [turns - HOUR]),
    ]
  })
  const from = Math.min(hourOf(now), ...firsts.flat())
  return { version: 1, from, next: {}, written: {}, cleared: [] }
}

interface Log {
  bot: string
  /**
   * `hour` is whose file it goes into: that of its time, and never one before that of the line before
   * it. So a line that was written late is in one file, and the log is in its own order.
   */
  lines: { hour: number; kept: Kept & { seq: number } }[]
  /** The number of the line that comes after them. */
  next: number
  damaged: number
}

/** The lines of a signal log from number `first` on, without those of the runs in `gone`. None goes into an hour before `from`. */
async function readLog(
  store: DocumentStore,
  owner: BotOwner,
  first: number,
  from: number,
  gone: readonly string[]
): Promise<Log> {
  const bot = botIdOf(owner)
  const begin = Math.max(1, first - BEFORE)
  const read = await readSignalLines(store, owner, begin)
  const sound = read.filter(isSignalEntry)
  const signals = new Map<number, { run: string; ticker: string }>()
  const note = ({ seq, line }: SignalEntry): void => {
    if (line.kind === "signal")
      signals.set(seq, { run: line.runId, ticker: line.ticker })
  }
  sound.forEach(note)
  /** What a line belongs to. An order can rest for longer than the lines before it reach back. */
  const aboutOf = async ({ line }: SignalEntry) => {
    if ("runId" in line)
      return { run: line.runId, ticker: "ticker" in line ? line.ticker : "" }
    if (!signals.has(line.signal))
      (await readSignalLines(store, owner, line.signal, line.signal))
        .filter(isSignalEntry)
        .forEach(note)
    return signals.get(line.signal) ?? { run: "", ticker: "" }
  }
  const stays = new Set(withoutRuns(sound, gone))
  const lines: Log["lines"] = []
  let damaged = 0
  let last = { seq: begin - 1, ts: 0 }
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
      hour,
      kept: { ...last, type: "signal_log", bot, ...about, msg: entry },
    })
  }
  return { bot, lines, next: Math.max(first, last.seq + 1), damaged }
}

/** The turns, the samples of the reaction time and the notes for studies that a bot saved in an hour. */
async function readHour(
  store: DocumentStore,
  owner: BotOwner,
  hour: number,
  gone: readonly string[]
): Promise<Kept[]> {
  const bot = botIdOf(owner)
  const { value } = await turnHourOf(owner, hour).load(store)
  const kept: Kept[] = []
  // Not by `readTurns`: it leaves out an outcome that this code does not know.
  for (const [run, legs] of Object.entries(value?.runs ?? {})) {
    if (gone.includes(run)) continue
    for (const [leg, markets] of Object.entries(legs))
      for (const [ticker, turns] of Object.entries(markets))
        for (const [second, outcome] of Object.entries(turns))
          kept.push({
            ...{ ts: Number(second) * 1_000, type: "turn", bot, run, ticker },
            msg: { leg: leg === "" ? null : leg, outcome },
          })
  }
  if (isRecord(value?.frames))
    for (const [ts, sample] of Object.entries(value.frames))
      kept.push({
        ...{ ts: Number(ts), type: "frame", bot, run: "", ticker: "" },
        msg: sample,
      })
  const [study, predictions] = await Promise.all([
    readLinesOf("study", store, owner, hour, gone),
    readLinesOf("predictions", store, owner, hour, gone),
  ])
  return [...kept, ...study, ...predictions]
}

/**
 * `<folder>/<yyyy-mm-dd>/<hh-mm-ss.mmm>.jsonl` in the folder of the bot. A file is written once, and its
 * name is the moment that it was saved: a line in it can be about an order that was sent hours earlier.
 */
async function readLinesOf(
  folder: "study" | "predictions",
  store: DocumentStore,
  owner: BotOwner,
  hour: number,
  gone: readonly string[]
): Promise<Kept[]> {
  const bot = botIdOf(owner)
  const [day, of] = nameOfHour(hour).split("T")
  const prefix = `${botFolder(owner)}${folder}/${day}/${of}-`
  const names: string[] = []
  let next: string | null = null
  do {
    const page = await store.list(prefix, next)
    names.push(...page.documents.map(({ name }) => name))
    next = page.next
  } while (next !== null)
  const files = await inTurns(names, async (name) => ({
    time: name.slice(prefix.length).replace(/\.jsonl$/, ""),
    body: (await store.read(name))?.body,
  }))
  return files.flatMap(({ time, body }) => {
    const ts = Date.parse(`${day}T${of}:${time.replace("-", ":")}Z`)
    return new TextDecoder()
      .decode(body)
      .split("\n")
      .filter((line) => line !== "")
      .flatMap((line): Kept[] => {
        const msg = parsed(line)
        const text = (field: string): string =>
          isRecord(msg) && typeof msg[field] === "string" ? msg[field] : ""
        const run = text("runId")
        return gone.includes(run) || isOfAny(msg, gone)
          ? []
          : [
              {
                ...{
                  ts: Number.isNaN(ts) ? hour : ts,
                  type: "study",
                  bot,
                  run,
                },
                ...{ ticker: text("ticker"), msg },
              },
            ]
      })
  })
}

/** Whether it is about an order of one of these runs. The note of an order that ended after its run has no `runId`. */
const isOfAny = (msg: unknown, runs: Iterable<string>): boolean => {
  const id = isRecord(msg) ? msg.clientId : undefined
  return typeof id === "string" && [...runs].some((run) => isOrderOf(id, run))
}

/** A line that is no JSON is kept as text. */
function parsed(line: string): unknown {
  try {
    return JSON.parse(line)
  } catch {
    return line
  }
}

/** Takes the runs that were deleted since out of the settled files. Those after them are made anew anyway. */
async function clear(
  store: DocumentStore,
  before: Copied,
  deleted: readonly DeletedRun[]
): Promise<number> {
  const hours = new Map<number, Set<string>>()
  for (const { runId, startedTs, endedTs, deletedTs } of deleted) {
    if (before.cleared.includes(runId)) continue
    const last = Math.min((endedTs ?? deletedTs) + LATE_MS, before.from - 1)
    for (let hour = hourOf(startedTs) - HOUR; hour <= last; hour += HOUR)
      hours.set(hour, (hours.get(hour) ?? new Set()).add(runId))
  }
  const cleared = await inTurns([...hours], async ([hour, runs]) => {
    const found = await store.read(botRecordsFile(hour))
    if (!found) return false
    const lines = zstdDecompressSync(found.body)
      .toString()
      .split("\n")
      // The last two are the note and the nothing after it.
      .slice(0, -2)
    const left = lines.filter((line) => {
      const { run, msg } = JSON.parse(line.slice(line.indexOf("\t") + 1)) as {
        run: string
        msg?: unknown
      }
      return !(runs.has(run) || isOfAny(msg, runs))
    })
    if (left.length === lines.length) return false
    await writeText(store, hour, textOf(hour, left))
    return true
  })
  return cleared.filter(Boolean).length
}
