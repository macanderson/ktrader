/**
 * One made-up relay of shifts, from a seed. Real shifts record a `ShakyKalshi`
 * across the turn of an hour while everything a function on Vercel can suffer
 * happens to them: they start late, die without a word, lose the line, miss
 * messages, cannot reach the store, or overlap by seconds or not at all. Then
 * the real packer joins what is in the store.
 *
 * The rule that must hold, for every market and every moment:
 *
 * - An order book the packed hour gives is the one the exchange had then.
 * - Where at least one shift knew the book, the packed hour gives it.
 * - Where the packed hour gives none, a gap marks it.
 *
 * And every trade and index reading any shift stored is in the packed hours
 * exactly once.
 *
 * Time is five times as fast as on Vercel, so that more goes wrong in a short
 * run: a shift lasts up to 45 seconds and writes a part every 3.
 */
import { generateKeyPairSync } from "node:crypto"

import type { Book, BookLevel, Price, Qty } from "@ktrader/core"
import { createRandom } from "@ktrader/core/testing/random"
import { memoryStore } from "@ktrader/db/blob"
import type { DocumentStore } from "@ktrader/db/blob"
import type { Line as Wire, Timing } from "@ktrader/kalshi/connection"
import { NOON } from "@ktrader/kalshi/testing/markets"
import { bookMark, ShakyKalshi } from "@ktrader/kalshi/testing/shaky-kalshi"
import type { Habits, Weather } from "@ktrader/kalshi/testing/shaky-kalshi"
import { StepClock } from "@ktrader/kalshi/testing/step-clock"

import { INDEX_STREAM } from "../../families"
import {
  HOUR,
  hourOf,
  hourStart,
  readLine,
  SECOND,
  tickerOf,
} from "../../format"
import type { Line } from "../../format"
import { readHour, readManifest } from "../../reader"
import { bookAt, replayBooks } from "../../replay"
import type { BookReplay } from "../../replay"
import { documentFiles, sha256 } from "../../stores"
import { LEAD, TAIL } from "../../following"
import { identityOf } from "../join"
import { listParts, packHours } from "../packer"
import { PARTS, unpackPart } from "../parts"
import type { Part } from "../parts"
import { Shift } from "../shift"

const FAMILY = "KXBTCD"
/**
 * Four hourly contracts. Two are recorded for the whole run. One is taken up
 * during it, as a market that is about to open, and one is let go, as a market
 * that closed. Every shift does that by its own clock, a moment apart.
 */
const TICKERS = [60_000, 60_250, 60_500, 60_750].map(
  (strike) => `${FAMILY}-27JAN0513-T${strike}`
)
const [, , OPENING = "", CLOSING = ""] = TICKERS
/** When the shifts take the one up and let the other go, from the start of the run. */
const TAKEN_UP = 40 * SECOND
const LET_GO = 110 * SECOND
/** Never used: the line is made up. */
const KEY = {
  keyId: "relay",
  privateKey: generateKeyPairSync("ed25519").privateKey,
}
/** Five times as fast as the real thing. */
const QUICK: Timing = {
  silenceMs: 5 * SECOND,
  answerMs: SECOND,
  retryMs: 100,
  longestRetryMs: 6 * SECOND,
  refusedMs: 12 * SECOND,
  spacingMs: 50,
  stableMs: 6 * SECOND,
  tickMs: 50,
}
/** The hour turns in the middle of the run. */
const TURN = NOON + HOUR
const BEFORE = 80 * SECOND
const AFTER = 80 * SECOND
/** How often the cron starts a shift, and how often a part is written. */
const EVERY = 15 * SECOND
const PART = 3 * SECOND
/** How far the clock runs between two looks at what the store and Kalshi's lists answered. */
const SLICE = 100
/** How long a message takes on the stand-in's line. */
const TRANSIT = 2
const WHY =
  "The seeded test compares the packed hour with the stand-in exchange."

export interface RelayResult {
  seed: number
  /** What broke the rule, or null when it held. */
  problem: string | null
  /** How many times a book was compared with the exchange. */
  checks: number
  shifts: number
  /** Shifts that died without a last part. */
  died: number
  /** Books that were handed from one shift to the next. */
  handovers: number
  /** Gaps in the packed hours of the contracts, and how many of them never ended. */
  gaps: number
  openGaps: number
  /** Milliseconds, over all markets, in which the packed hours knew the book. */
  knownMs: number
  notes: string[]
}

export interface RelayOptions {
  /** Keeps a line about everything that happens, for reading a failed run. */
  keepNotes?: boolean
  /** Nothing goes wrong: every shift starts on time and lives its whole life. */
  calm?: boolean
}

/** Thrown at the first broken rule, to end the run there. */
class Broken extends Error {}

interface Stored {
  id: string
  /** The shift's lines of the contracts, of all its hours, in order. */
  lines: Line[]
  /** Up to when it vouches for an order book. */
  provenTo: number
  gaps: Extract<Line, { t: "gap" }>[]
  replay: BookReplay
  next: number
}

const pairs = (side: readonly BookLevel[]): [Price, Qty][] =>
  side.map(({ price, qty }) => [price, qty])

const markOf = ({ bids, asks }: Book): number =>
  bookMark(pairs(bids), pairs(asks))

/** One line in a few words, for reading a failed run. */
function brief(line: Line): string {
  const at = line.seenTs - TURN
  if (line.t === "snapshot")
    return `${at} snapshot ${line.src} ${tickerOf(line.msg) ?? ""} ${line.shift ?? ""}`
  if (line.t === "delta") return `${at} delta ${tickerOf(line.msg) ?? ""}`
  if (line.t === "gap")
    return `${at} gap ${line.scope ?? "all"} ${line.cause} from ${line.fromTs === null ? "unknown" : line.fromTs - TURN} ${line.id}${line.carried ? " carried" : ""}`
  if (line.t === "resume") return `${at} resume ${line.id}`
  if (line.t === "follow" || line.t === "unfollow")
    return `${at} ${line.t} ${line.ticker}`
  return `${at} ${line.t}`
}

const drain = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve)
  })

export async function runRelay(
  seed: number,
  options: RelayOptions = {}
): Promise<RelayResult> {
  const theirs = createRandom(seed)
  const ours = createRandom(seed ^ 0x5bd1e995)
  const fate = createRandom(seed ^ 0x2545f491)
  const random = (): number => theirs.uniform()
  const chance = (p: number): boolean => fate.uniform() < p
  const below = (n: number): number => Math.floor(fate.uniform() * n)
  const some = (most: number): number =>
    options.calm || random() < 0.5 ? 0 : random() * most

  const weather: Weather = {
    lost: some(0.02),
    repeated: some(0.02),
    late: some(0.02),
    lateMs: 1 + Math.floor(random() * 2 * SECOND),
    ignored: some(0.1),
    stalled: some(0.2),
    stallMs: 1 + Math.floor(random() * 2 * SECOND),
    refused: some(0.3),
    cutsPerMinute: some(3),
    endsPerMinute: some(3),
    unsaid: some(0.5),
    blackoutsPerMinute: some(2),
    blackoutMs: 1 + Math.floor(random() * 3 * SECOND),
  }
  const habits: Habits = {
    again:
      (["joins", "opens another", "is refused"] as const)[
        Math.floor(random() * 3)
      ] ?? "joins",
    booksOnAdd: random() < 0.5,
    bookFirst: random() < 0.5,
  }

  const start = TURN - BEFORE
  const end = TURN + AFTER
  const clock = new StepClock(start)
  const notes: string[] = []
  const note = options.keepNotes
    ? (line: string): void => {
        notes.push(`${clock.now() - TURN} ${line}`)
      }
    : undefined
  note?.(`weather ${JSON.stringify(weather)} ${JSON.stringify(habits)}`)
  const kalshi = new ShakyKalshi({
    clock,
    random,
    tickers: TICKERS,
    weather,
    habits,
    note,
  })

  // What every book really was, at every moment.
  const truth = new Map(
    TICKERS.map((ticker) => [
      ticker,
      { ts: [] as number[], mark: [] as number[] },
    ])
  )
  const look = (): void => {
    for (const [ticker, { ts, mark }] of truth) {
      if (mark.length > 0 && kalshi.has(ticker, mark.at(-1) ?? 0)) continue
      const { bid, ask } = kalshi.truth(ticker)
      ts.push(clock.now())
      mark.push(bookMark(bid, ask))
    }
  }
  /**
   * A message that the line held back reaches a recorder late, and nobody can
   * tell before the next one arrives. So a book heard at one moment is the
   * exchange's book of that moment, or of at most this long before.
   */
  const held = weather.late > 0 ? weather.lateMs : 0
  /** Whether the exchange had this book when a message heard at `at` was sent, or within what the line may hold back. */
  const wasTrue = (ticker: string, mark: number, at: number): boolean => {
    const { ts, mark: marks } = truth.get(ticker) ?? { ts: [], mark: [] }
    const [from, to] = [at - TRANSIT - held, at - TRANSIT]
    let [low, high] = [0, ts.length - 1]
    if (high < 0 || (ts[0] ?? 0) > to) return false
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if ((ts[middle] ?? 0) <= to) low = middle
      else high = middle - 1
    }
    // The state at `to`, and every state before it that still stood at `from`.
    for (let i = low; i >= 0; i--) {
      if (marks[i] === mark) return true
      if ((ts[i] ?? 0) <= from) break
    }
    return false
  }
  look()

  const primary = memoryStore()
  const second = memoryStore()
  /** For a while the store cannot be reached at all. */
  const downFrom =
    !options.calm && chance(0.3) ? start + below(BEFORE + AFTER) : Infinity
  const downTo = downFrom + below(12 * SECOND)
  const failing = options.calm || chance(0.5) ? 0 : fate.uniform() * 0.2
  const listFails = options.calm || chance(0.5) ? 0 : fate.uniform() * 0.3
  const rows = TICKERS.map((ticker) => ({
    ticker,
    open_time: new Date(
      ticker === OPENING ? start + TAKEN_UP + LEAD : start - HOUR
    ).toISOString(),
    close_time: new Date(
      ticker === CLOSING ? start + LET_GO - TAIL : end + 30 * HOUR
    ).toISOString(),
    status: "active",
  }))

  const shifts: { shift: Shift; kill: () => void; isAlive: () => boolean }[] =
    []
  let died = 0
  const startShift = (lifeMs: number, diesAfter: number | null): void => {
    let alive = true
    const lines = new Set<Wire>()
    const gated =
      (run: () => void): (() => void) =>
      () => {
        if (alive) run()
      }
    const store: DocumentStore = {
      ...primary,
      async write(name, body) {
        // A function that was cut off writes nothing more.
        if (!alive) return new Promise<string>(() => undefined)
        const now = clock.now()
        if (now >= downFrom && now < downTo)
          throw new Error("the store cannot be reached")
        if (chance(failing)) {
          // Half the time the part arrived and only the answer was lost.
          if (chance(0.5)) await primary.write(name, body)
          throw new Error("the store did not answer")
        }
        return primary.write(name, body)
      },
    }
    const startedTs = clock.now()
    const shift = new Shift({
      credentials: KEY,
      socketUrl: "wss://shaky.test",
      rest: {
        list: () =>
          chance(listFails)
            ? Promise.reject(new Error("Kalshi answered 503"))
            : Promise.resolve(rows),
      },
      store,
      clock: {
        now: clock.now,
        every: (ms, run) => clock.timers.every(ms, gated(run)),
        after: (ms, run) => clock.timers.after(ms, gated(run)),
      },
      random: () => ours.uniform(),
      log: (level, text) => {
        note?.(`${level} ${text}`)
      },
      families: [FAMILY],
      coins: ["BTC"],
      indexIds: { BTC: "BRTI" },
      verifyMs: 10 * SECOND,
      listMs: 10 * SECOND,
      endTs: startedTs + lifeMs,
      lastWriteTs: startedTs + lifeMs + 10 * SECOND,
      partMs: PART,
      timing: QUICK,
      dial: (events) => {
        const line = kalshi.dial({
          onOpen: gated(events.onOpen),
          onPing: gated(events.onPing),
          onPong: (text) => {
            if (alive) events.onPong(text)
          },
          onMessage: (text) => {
            if (alive) events.onMessage(text)
          },
          onClose: (refusal) => {
            if (alive) events.onClose(refusal)
          },
        })
        lines.add(line)
        return line
      },
      timers: {
        every: (ms, run) => clock.timers.every(ms, gated(run)),
        after: (ms, run) => clock.timers.after(ms, gated(run)),
      },
      spotExchanges: () => [],
    })
    note?.(
      `shift ${shift.id} starts for ${lifeMs} ms${diesAfter === null ? "" : `, dies after ${diesAfter}`}`
    )
    const kill = (): void => {
      if (!alive) return
      alive = false
      for (const line of lines) line.cut()
    }
    shifts.push({ shift, kill, isAlive: () => alive })
    if (diesAfter !== null)
      clock.at(startedTs + diesAfter, () => {
        note?.(`shift ${shift.id} dies`)
        died += 1
        kill()
      })
  }

  // The cron: a shift every 15 seconds, some of them late, some short, some that die.
  for (let at = start; at < end - 5 * SECOND; at += EVERY) {
    const calm = options.calm === true
    const late = calm || chance(0.6) ? 0 : below(8 * SECOND)
    const lifeMs = calm
      ? 33 * SECOND
      : chance(0.3)
        ? 12 * SECOND + below(8 * SECOND)
        : 25 * SECOND + below(20 * SECOND)
    const diesAfter = !calm && chance(0.25) ? below(lifeMs) : null
    clock.at(at + late, () => {
      startShift(lifeMs, diesAfter)
    })
  }

  let problem: string | null = null
  let checks = 0
  let handovers = 0
  let gapCount = 0
  let openGaps = 0
  const carriedOn = new Set<string>()
  let knownMs = 0
  try {
    for (let at = start; at < end; at += SLICE) {
      clock.runUntil(Math.min(end, at + SLICE), look)
      await drain()
    }
    // The run is over. Whoever is still alive ends as a shift does.
    for (const { shift, isAlive } of shifts) if (isAlive()) void shift.end()
    for (let i = 0; i < 20; i++) await drain()

    // What every shift left in the store, before the packer takes it away.
    const stored: Stored[] = []
    const storedIds: Record<string, Set<string>> = {
      [FAMILY]: new Set(),
      [INDEX_STREAM]: new Set(),
    }
    const listed = await listParts(primary)
    for (const stream of [FAMILY, INDEX_STREAM]) {
      const byShift = new Map<string, Part[]>()
      for (const [, hours] of [...(listed.get(stream) ?? [])].sort(
        ([a], [b]) => (a < b ? -1 : 1)
      ))
        for (const [id, parts] of hours)
          for (const name of [...parts.values()].sort((a, b) => a.n - b.n)) {
            const body = (await primary.read(name.name))?.body
            const part = body && unpackPart(body, name)
            if (!part) throw new Broken(`The part ${name.name} cannot be read.`)
            byShift.set(id, [...(byShift.get(id) ?? []), part])
          }
      for (const [id, parts] of byShift) {
        const lines = parts.flatMap((part) => part.lines.map(readLine))
        for (const line of lines) {
          const identity = identityOf(line)
          if (identity !== null) storedIds[stream]?.add(identity)
        }
        if (stream !== FAMILY) continue
        const last = parts.at(-1)
        if (options.keepNotes) {
          for (const { meta } of parts)
            notes.push(
              `part ${id} ${meta.hour} ${meta.n} from ${meta.fromTs - TURN} to ${meta.toTs - TURN} proven ${meta.provenTs === null ? "never" : meta.provenTs - TURN}${meta.last ? " last" : ""}`
            )
          for (const line of lines) notes.push(`shift ${id} ${brief(line)}`)
        }
        stored.push({
          id,
          lines,
          provenTo: Math.min(
            last?.meta.toTs ?? -Infinity,
            last?.meta.provenTs ?? -Infinity
          ),
          gaps: lines.filter((line) => line.t === "gap"),
          replay: replayBooks(),
          next: 0,
        })
      }
    }

    const now = TURN + 2 * HOUR
    const packing = {
      primary,
      second,
      now: () => now,
      log: (level: string, text: string) => {
        note?.(`${level} ${text}`)
      },
      deadline: Infinity,
    }
    // Two packers at once, as when a run is started twice.
    const [report, other] = await Promise.all([
      packHours(packing),
      packHours(packing),
    ])
    for (const { problems } of [report, other])
      if (problems.length > 0)
        throw new Broken(`The packer said: ${problems.join(" ")}`)
    const left = await primary.list(`${PARTS}/`)
    if (left.documents.length > 0)
      throw new Broken(
        `${left.documents.length} parts are left after packing, such as ${left.documents[0]?.name ?? ""}.`
      )

    // The recorder's own reader opens the packed hours.
    const files = documentFiles(primary)
    const hours = [hourOf(TURN - 1), hourOf(TURN)]
    const packed = new Map<string, Line[]>()
    const packedIds: Record<string, Map<string, number>> = {
      [FAMILY]: new Map(),
      [INDEX_STREAM]: new Map(),
    }
    for (const stream of [FAMILY, INDEX_STREAM])
      for (const hour of hours) {
        const read = await readHour(files, stream, hour, {
          now,
          unseal: { reason: WHY, who: "relay test" },
        })
        const lines: Line[] = []
        for await (const line of read.lines()) lines.push(line)
        const { entry } = read
        if (!entry.copies.primary || !entry.copies.second)
          throw new Broken(`${stream} ${hour} is not confirmed in both stores.`)
        const copy = (await second.read(entry.name))?.body
        if (!copy || sha256(copy) !== entry.sha256)
          throw new Broken(`The second copy of ${stream} ${hour} differs.`)
        const from = hourStart(hour)
        let before = from
        for (const line of lines) {
          if (line.seenTs < before)
            throw new Broken(
              `${stream} ${hour} is out of order at ${line.seenTs - TURN}.`
            )
          before = line.seenTs
          if (line.t !== "end" && line.seenTs >= from + HOUR)
            throw new Broken(`${stream} ${hour} holds a line of the next hour.`)
          const identity = identityOf(line)
          if (identity !== null) {
            const ids = packedIds[stream]
            ids?.set(identity, (ids.get(identity) ?? 0) + 1)
          }
        }
        const last = lines.at(-1)
        if (lines[0]?.t !== "header" || last?.t !== "end")
          throw new Broken(`${stream} ${hour} is not a whole file.`)
        if (last.lines !== lines.length - 1 || !entry.stats?.ended)
          throw new Broken(`${stream} ${hour} counts its lines wrong.`)
        if (stream === FAMILY) packed.set(hour, lines)
        if (stream === FAMILY && options.keepNotes)
          for (const line of lines) notes.push(`packed ${brief(line)}`)
        if (stream === FAMILY) gapCount += entry.stats.gaps.length
        // A gap that is still open at the end of an hour goes on in the next, or the run ended in it.
        for (const gap of stream === FAMILY ? entry.stats.gaps : [])
          if (gap.toTs === null && hour === hours[0]) carriedOn.add(gap.id)
          else if (gap.toTs === null) openGaps += 1
          else carriedOn.delete(gap.id)
      }
    if ((await readManifest(files, hours[0]?.slice(0, 10) ?? "")) === null)
      throw new Broken("The day has no manifest.")

    // Every trade and index reading a shift stored is there exactly once.
    for (const stream of [FAMILY, INDEX_STREAM]) {
      const ids = packedIds[stream] ?? new Map<string, number>()
      for (const [identity, count] of ids)
        if (count !== 1)
          throw new Broken(`${identity} is in the packed hours ${count} times.`)
      for (const identity of storedIds[stream] ?? [])
        if (!ids.has(identity))
          throw new Broken(`${identity} was stored by a shift and is missing.`)
      for (const identity of ids.keys())
        if (!storedIds[stream]?.has(identity))
          throw new Broken(`${identity} is packed, but no shift stored it.`)
    }

    // Every moment at which anything could differ.
    const moments = new Set<number>()
    const add = (ts: number): void => {
      if (ts >= hourStart(hours[0] ?? "") && ts < end + 5 * SECOND) {
        moments.add(ts)
        moments.add(ts + 1)
      }
    }
    for (const lines of packed.values())
      for (const { seenTs } of lines) add(seenTs)
    for (const { lines, provenTo } of stored) {
      for (const { seenTs } of lines) add(seenTs)
      add(provenTo)
    }
    for (const { ts } of truth.values())
      for (const changed of ts) add(changed + TRANSIT)
    add(start)
    add(TURN - 1)

    const all = hours.flatMap((hour) => packed.get(hour) ?? [])
    let replay = replayBooks()
    let next = 0
    const marked = new Set<string>()
    /** Markets the packed hours record at this moment, and those whose first book is still to come. */
    const followed = new Set<string>()
    const awaited = new Set<string>()
    const known = new Map<string, number>()
    let last = start
    for (const moment of [...moments].sort((a, b) => a - b)) {
      knownMs += known.size * (moment - last)
      last = moment
      for (; next < all.length; next++) {
        const line = all[next]
        if (!line || line.seenTs > moment) break
        // A new file stands by itself.
        if (line.t === "header") replay = replayBooks()
        replay.apply(line)
        if (line.t === "follow") {
          if (!followed.has(line.ticker)) awaited.add(line.ticker)
          followed.add(line.ticker)
        } else if (line.t === "unfollow") {
          followed.delete(line.ticker)
          awaited.delete(line.ticker)
          marked.delete(line.ticker)
        }
        if (line.t === "gap") {
          if (line.scope === undefined)
            for (const ticker of TICKERS) marked.add(ticker)
          else marked.add(line.scope)
        } else if (line.t === "snapshot") {
          const ticker = tickerOf(line.msg) ?? ""
          if (replay.knows(ticker)) marked.delete(ticker)
          awaited.delete(ticker)
          if (!followed.has(ticker))
            throw new Broken(
              `The packed hour has a book of ${ticker} at ${line.seenTs - TURN} ms from the turn of the hour without saying that it records that market.`
            )
          if (line.src === "handover") handovers += 1
        }
      }
      for (const shift of stored)
        for (; shift.next < shift.lines.length; shift.next++) {
          const line = shift.lines[shift.next]
          if (!line || line.seenTs > moment) break
          shift.replay.apply(line)
        }
      const where = `at ${moment - TURN} ms from the turn of the hour`
      for (const ticker of TICKERS) {
        checks += 1
        const book = replay.book(ticker)
        const mark = book ? markOf(book) : null
        if (book) known.set(ticker, moment)
        else known.delete(ticker)
        if (mark !== null && !wasTrue(ticker, mark, moment))
          throw new Broken(
            `The packed hour has a book of ${ticker} ${where} that the exchange did not have then.`
          )
        // Books are never mixed: what the packed hour gives is one shift's own book.
        if (
          mark !== null &&
          !stored.some((shift) => {
            const own = shift.replay.book(ticker)
            return own !== null && markOf(own) === mark
          })
        )
          throw new Broken(
            `The packed hour has a book of ${ticker} ${where} that no shift had then.`
          )
        for (const shift of stored) {
          const own = shift.replay.book(ticker)
          const inDoubt = shift.gaps.some(
            ({ seenTs, fromTs, scope }) =>
              seenTs > moment &&
              fromTs !== null &&
              fromTs < moment &&
              (scope === undefined || scope === ticker)
          )
          if (!own || inDoubt || moment > shift.provenTo) continue
          if (!wasTrue(ticker, markOf(own), moment))
            throw new Broken(
              `Shift ${shift.id} vouches for a book of ${ticker} ${where} that the exchange did not have then.`
            )
          if (!book)
            throw new Broken(
              `Shift ${shift.id} knew the book of ${ticker} ${where}, and the packed hour does not.`
            )
        }
        // A market that is not recorded, or was only just taken up, needs no gap.
        if (
          !book &&
          !marked.has(ticker) &&
          followed.has(ticker) &&
          !awaited.has(ticker)
        )
          throw new Broken(
            `The packed hour has no book of ${ticker} ${where} and no gap that says so.`
          )
      }
    }

    // And the reader's own way of asking for one book at one moment agrees.
    for (let i = 0; i < 6; i++) {
      const ticker = TICKERS[below(TICKERS.length)] ?? ""
      const moment = start + below(BEFORE + AFTER)
      const hour = hourOf(moment)
      const read = await readHour(files, FAMILY, hour, {
        now,
        unseal: { reason: WHY, who: "relay test" },
      })
      const book = await bookAt(read.lines(), ticker, moment, read.laterDoubts)
      checks += 1
      if (book && !wasTrue(ticker, markOf(book), moment))
        throw new Broken(
          `The reader gives a book of ${ticker} at ${moment - TURN} ms from the turn of the hour that the exchange did not have then.`
        )
    }
  } catch (error) {
    if (!(error instanceof Broken)) throw error
    problem = error.message
  }
  for (const { kill } of shifts) kill()
  return {
    seed,
    problem,
    checks,
    shifts: shifts.length,
    died,
    handovers,
    gaps: gapCount,
    openGaps: openGaps + carriedOn.size,
    knownMs,
    notes,
  }
}
