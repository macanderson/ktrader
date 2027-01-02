/**
 * Joins what several shifts recorded of one stream in one hour into the hour's
 * file, the same file the recorder on a server writes. It only works on lines:
 * it reads no store and no clock, so the same lines always give the same file.
 *
 * The rules:
 *
 * - Trades, news about markets and index readings are taken once, from the
 *   shift that heard them first. What the hour before already holds is left out.
 * - An order book is never mixed from two shifts. The file follows one shift
 *   for as long as that shift knew the book exactly. Where that ends, it goes on
 *   with the shift that knows the book for the longest time from there: first
 *   that shift's whole book at that moment, marked as a handover, then its
 *   changes. Exchange prices are followed the same way.
 * - A shift knew a book exactly at a moment when its own recording, read with
 *   the recorder's replay, has the book then, and no later gap of its own
 *   reaches back to before that moment, and the moment is not after the last
 *   order book message it heard. Kalshi numbers those messages, so up to the
 *   last one nothing was missed.
 * - Where no shift knew a book, the file has a gap, as on a server. The gap
 *   starts at the first millisecond nobody vouches for and ends with the next
 *   whole book.
 *
 * A busy hour does not fit into memory as text. So the join reads every shift
 * once, remembers the numbers of its lines, and reads the lines again when it
 * writes them (`blocks.ts`). It does its work in small steps, because the shifts
 * that record right now may run in the same process.
 */
import { formatPriceWire, formatQtyWire } from "@ktrader/core"

import { INDEX_STREAM, SPOT_STREAM } from "../families"
import {
  FORMAT,
  HOUR,
  hourStart,
  readLine,
  RECORDER,
  sealedUntil,
  tickerOf,
} from "../format"
import type { GapCause, Line, LineOf } from "../format"
import { restartGapId } from "../journal"
import { replayBooks } from "../replay"
import type { BookReplay } from "../replay"
import { Column, Texts, Unpacked } from "./blocks"
import type { Block } from "./blocks"

/** What one shift stored of one stream, as far as its parts are whole. */
export interface ShiftLines {
  shift: string
  /** When the shift began. */
  startedTs: number
  /** Its lines of the hour, in order, without line breaks. */
  lines: readonly string[]
  /** Its lines after the hour. Only read for doubts that reach back into the hour. */
  later: readonly string[]
  /** The stored lines are complete up to this moment. */
  toTs: number
  /** When it last heard an order book message, as its last part says. */
  provenTs: number | null
}

/** The same with its lines in blocks, which are only unpacked when they are needed. */
export interface ShiftBlocks extends Omit<ShiftLines, "lines" | "later"> {
  lines: readonly Block[]
  later: readonly Block[]
}

/** A gap that was still open when a file ended. */
export interface OpenGap {
  id: string
  cause: GapCause
  fromTs: number | null
  scope?: string
}

/** What the next hour has to know about a finished one. */
export interface Carry {
  /** Markets that were being recorded when it ended. */
  followed: Set<string>
  /** Markets whose order book was known when it ended. */
  known: Set<string>
  gaps: OpenGap[]
  /** The trades, the news and the index readings it holds, each by what makes it one of a kind. */
  seen: Set<string>
  /** By "exchange:coin": why the exchange was not matching orders when the hour ended. */
  halted: Map<string, string>
  /**
   * The coins of an index file and the "exchange:coin" pairs of a price file.
   * One that the next hour says nothing about is missing there, and gets a gap.
   */
  scopes: Set<string>
}

/** The scope of a gap in the news about a family's markets, as `contracts.ts` writes it. */
const NEWS = "news"
/** The scope this file uses for a gap of the whole stream. A line has none. */
const WHOLE = ""

/** Lines of the same millisecond go in this order. */
const FIRST = 0
const USUAL = 1
/** A gap of the whole stream empties every book, so it goes after what the books still needed. */
const WHOLE_GAP = 2
/** And the books that are known all the same go after it. */
const AFTER = 3

/** So many lines are read or written before others get a turn. */
const STEP = 1_000
/** A step without lines to write. */
const NOTHING: readonly string[] = []
/** Blocks that stay unpacked: two for each of the three shifts that can run at once, and two more. */
const UNPACKED = 8

/** A stretch of time during which a shift knew something exactly. Both ends count. */
interface Stretch {
  shift: View
  from: number
  to: number
  /** The line it began with. -1 when it began before the shift's first line of the hour. */
  line: number
  /** Why it ended. Null when the shift's lines end there. */
  ended: GapCause | "unfollow" | null
}

interface Span {
  from: number
  to: number
}

interface Heard {
  key: string
  seenTs: number
  line: number
}

/** What a shift said about one order book, or about one exchange's prices of one coin. */
interface Kept {
  /** The numbers of its lines, in order. */
  lines: Column
  known: Stretch[]
  /** By line: why the exchange stopped matching orders, or null when it went on. */
  halts: Map<number, string | null>
}

/** One shift's lines, read once. */
interface View {
  id: string
  texts: Texts
  /** When each line arrived. */
  seen: Column
  /** The first moment the shift says anything about. */
  firstTs: number
  /** The last moment its stored lines are complete for. */
  toTs: number
  /** Order books by market, exchange prices by "exchange:coin": their lines, and when they were known. */
  kept: Map<string, Kept>
  follows: Map<string, Stretch[]>
  /** The lines that `follows` begin with. */
  followLines: Map<number, LineOf<"follow">>
  /** By scope: when nothing was missing. */
  whole: Map<string, Stretch[]>
  heard: Heard[]
}

type Kind = "contracts" | "index" | "spot"

const kindOf = (stream: string): Kind =>
  stream === INDEX_STREAM
    ? "index"
    : stream === SPOT_STREAM
      ? "spot"
      : "contracts"

/** What makes a trade, a piece of news or an index reading one of a kind. Null for other lines. */
export function identityOf(line: Line): string | null {
  if (line.t === "trade") {
    const id = line.msg.trade_id
    return typeof id === "string"
      ? `trade ${id}`
      : `trade ${JSON.stringify(line.msg)}`
  }
  if (line.t === "market")
    return `market ${line.type} ${JSON.stringify(line.msg)}`
  if (line.t === "index")
    return line.ts === null
      ? `index ${line.coin} ${JSON.stringify(line.msg)}`
      : `index ${line.coin} ${line.ts}`
  return null
}

/** Reads a finished hour, line by line, for what the next one has to know. */
export function carryReader(): { add(line: Line): void; done(): Carry } {
  const replay = replayBooks()
  const followed = new Set<string>()
  const gaps = new Map<string, OpenGap>()
  const seen = new Set<string>()
  const halted = new Map<string, string>()
  const scopes = new Set<string>()
  let kind: Kind = "contracts"
  const add = (line: Line): void => {
    replay.apply(line)
    const identity = identityOf(line)
    if (identity !== null) seen.add(identity)
    switch (line.t) {
      case "header":
        kind = kindOf(line.stream)
        break
      case "snapshot":
      case "delta": {
        const ticker = tickerOf(line.msg)
        if (ticker !== null) followed.add(ticker)
        break
      }
      case "follow":
        followed.add(line.ticker)
        break
      case "unfollow":
        followed.delete(line.ticker)
        for (const [id, gap] of gaps)
          if (gap.scope === line.ticker) gaps.delete(id)
        break
      case "gap": {
        const { id, cause, fromTs, scope } = line
        if (kind === "contracts" && scope !== undefined && scope !== NEWS)
          followed.add(scope)
        if (kind !== "contracts" && scope !== undefined) scopes.add(scope)
        if (!gaps.has(id))
          gaps.set(id, {
            id,
            cause,
            fromTs,
            ...(scope !== undefined && { scope }),
          })
        break
      }
      case "resume":
        gaps.delete(line.id)
        break
      case "halt": {
        const key = `${line.venue}:${line.coin}`
        scopes.add(key)
        if (line.halted === null) halted.delete(key)
        else halted.set(key, line.halted)
        break
      }
      case "index":
        scopes.add(line.coin)
        break
      case "spot":
        scopes.add(`${line.venue}:${line.coin}`)
        break
      // Shifts do not record the fast feeds: "quote" and "print".
      case "trade":
      case "quote":
      case "print":
      case "market":
      case "clock":
      case "stop":
      case "end":
    }
  }
  return {
    add,
    done: () => ({
      followed,
      known: new Set(replay.tickers()),
      gaps: [...gaps.values()],
      seen,
      halted,
      scopes,
    }),
  }
}

/** What a finished hour leaves for the next one. */
export async function carryOf(
  lines: Iterable<Line> | AsyncIterable<Line>
): Promise<Carry> {
  const reader = carryReader()
  for await (const line of lines) reader.add(line)
  return reader.done()
}

/** Ends what is open at `limit`, and takes back what began after it. */
function cut(
  stretches: Stretch[],
  limit: number,
  ended: Stretch["ended"]
): void {
  for (;;) {
    const last = stretches.at(-1)
    if (!last) return
    if (last.from > limit) {
      stretches.pop()
      continue
    }
    if (last.to > limit) {
      last.to = limit
      last.ended = ended
    }
    return
  }
}

function begin(
  stretches: Stretch[],
  shift: View,
  from: number,
  line: number
): void {
  if (stretches.at(-1)?.to === Infinity) return
  stretches.push({ shift, from, to: Infinity, line, ended: null })
}

function listOf<T>(map: Map<string, T[]>, key: string): T[] {
  let list = map.get(key)
  if (!list) map.set(key, (list = []))
  return list
}

/** Reads one shift's lines: what it heard, and when it knew what. */
function* viewOf(
  input: ShiftBlocks,
  kind: Kind,
  start: number,
  unpacked: Unpacked
): Generator<readonly string[], View> {
  const texts = new Texts([...input.lines, ...input.later], unpacked)
  /** The first line after the hour. */
  const later = input.lines.reduce((sum, { count }) => sum + count, 0)
  const end = start + HOUR - 1
  const view: View = {
    id: input.shift,
    texts,
    seen: new Column("any"),
    firstTs: Math.max(start, input.startedTs),
    toTs: input.toTs,
    kept: new Map(),
    follows: new Map(),
    followLines: new Map(),
    whole: new Map(),
    heard: [],
  }
  /** A shift that began before the hour was whole at its start, unless a line says otherwise. */
  const wasRunning = input.startedTs < start
  const replay = replayBooks()
  const scopeOf = new Map<string, string>()
  const keptOf = (key: string): Kept => {
    let kept = view.kept.get(key)
    if (!kept) {
      kept = { lines: new Column("whole"), known: [], halts: new Map() }
      view.kept.set(key, kept)
    }
    return kept
  }
  const wholeOf = (scope: string): Stretch[] => {
    let whole = view.whole.get(scope)
    if (!whole) {
      view.whole.set(scope, (whole = []))
      if (wasRunning) begin(whole, view, start, -1)
      // A shift's first gap covers the news too. Once that gap ends, the list of markets was read.
      else if (kind === "contracts" && scope === NEWS)
        begin(whole, view, input.startedTs, -1)
    }
    return whole
  }
  if (kind === "contracts") {
    wholeOf(WHOLE)
    wholeOf(NEWS)
  }

  const take = (line: Line, i: number): void => {
    const { seenTs } = line
    view.seen.push(seenTs)
    switch (line.t) {
      case "snapshot":
      case "delta": {
        const ticker = tickerOf(line.msg)
        if (ticker === null) return
        const kept = keptOf(ticker)
        kept.lines.push(i)
        const knew = replay.knows(ticker)
        replay.apply(line)
        const knows = replay.knows(ticker)
        if (!knew && knows) begin(kept.known, view, seenTs, i)
        else if (knew && !knows) cut(kept.known, seenTs - 1, "book mismatch")
        return
      }
      case "gap": {
        const scope = line.scope ?? WHOLE
        scopeOf.set(line.id, scope)
        // A gap can reach back to before it was noticed.
        const limit = Math.min(seenTs - 1, line.fromTs ?? Infinity)
        replay.apply(line)
        if (kind !== "contracts") cut(wholeOf(scope), limit, line.cause)
        else if (scope === WHOLE) {
          cut(wholeOf(WHOLE), limit, line.cause)
          for (const { known } of view.kept.values())
            cut(known, limit, line.cause)
        } else if (scope === NEWS) cut(wholeOf(NEWS), limit, line.cause)
        else cut(keptOf(scope).known, limit, line.cause)
        return
      }
      case "resume": {
        const scope = scopeOf.get(line.id)
        if (scope === undefined) return
        // An order book is known again with its next whole book, not with this line.
        if (kind !== "contracts" || scope === WHOLE || scope === NEWS)
          begin(wholeOf(scope), view, line.toTs, i)
        return
      }
      case "follow":
        view.followLines.set(i, line)
        begin(listOf(view.follows, line.ticker), view, seenTs, i)
        return
      case "unfollow":
        replay.apply(line)
        cut(listOf(view.follows, line.ticker), seenTs - 1, "unfollow")
        cut(keptOf(line.ticker).known, seenTs - 1, "unfollow")
        return
      case "trade":
      case "market":
      case "index": {
        if (line.t === "index") wholeOf(line.coin)
        const key = identityOf(line)
        if (key !== null && i < later) view.heard.push({ key, seenTs, line: i })
        return
      }
      case "spot":
      case "halt": {
        const key = `${line.venue}:${line.coin}`
        const kept = keptOf(key)
        kept.lines.push(i)
        if (line.t === "halt") kept.halts.set(i, line.halted)
        wholeOf(key)
        return
      }
      // A file that is joined from shifts has no single clock, so it says nothing of one.
      case "clock":
      case "header":
      case "quote":
      case "print":
      case "stop":
      case "end":
    }
  }
  let i = 0
  for (const block of texts.blocks) {
    // Not through `texts`: this pass needs every block once and none of them again.
    for (const text of block.read()) {
      take(readLine(text), i)
      i += 1
      if (i % STEP === 0) yield NOTHING
    }
    yield NOTHING
  }

  // Beyond its last order book message a shift cannot vouch for a book.
  const proven = Math.min(input.toTs, input.provenTs ?? -Infinity)
  const within = (stretches: Stretch[], last: number): void => {
    cut(stretches, last, null)
    // Only the hour itself is of interest from here on.
    while ((stretches.at(-1)?.from ?? -Infinity) > end) stretches.pop()
    while (stretches.length > 0 && (stretches[0]?.to ?? 0) < start)
      stretches.shift()
    const [first] = stretches
    if (first && first.from < start) first.from = start
  }
  for (const { known } of view.kept.values())
    within(known, kind === "contracts" ? proven : input.toTs)
  for (const stretches of view.follows.values()) within(stretches, input.toTs)
  for (const [scope, stretches] of view.whole)
    within(
      stretches,
      kind === "contracts" && scope === WHOLE ? proven : input.toTs
    )
  if (kind === "spot")
    for (const [key, { known }] of view.kept) {
      // An exchange's prices are known for as long as nothing is missing from it.
      known.push(...(view.whole.get(key) ?? []))
    }
  return view
}

/** Stretches as one set of spans that do not touch, in order. */
function unionOf(stretches: readonly Span[]): Span[] {
  const sorted = stretches
    .filter(({ from, to }) => to >= from)
    .map(({ from, to }) => ({ from, to }))
    .sort((a, b) => a.from - b.from)
  const spans: Span[] = []
  for (const span of sorted) {
    const last = spans.at(-1)
    if (last && span.from <= last.to + 1) last.to = Math.max(last.to, span.to)
    else spans.push(span)
  }
  return spans
}

function overlapOf(a: readonly Span[], b: readonly Span[]): Span[] {
  const spans: Span[] = []
  for (const one of a)
    for (const other of b) {
      const from = Math.max(one.from, other.from)
      const to = Math.min(one.to, other.to)
      if (to >= from) spans.push({ from, to })
    }
  return unionOf(spans)
}

const covers = (spans: readonly Span[], ts: number): boolean =>
  spans.some(({ from, to }) => from <= ts && ts <= to)

const upTo = (stretch: Span, end: number): number => Math.min(stretch.to, end)

/** Which shift to follow from when to when: always the one that knows longest from there. */
function chainOf(
  stretches: readonly Stretch[],
  start: number,
  end: number
): { source: Stretch; from: number; to: number }[] {
  const pieces: { source: Stretch; from: number; to: number }[] = []
  const better = (a: Stretch, b: Stretch | null): boolean =>
    b === null || a.to > b.to || (a.to === b.to && a.shift.id < b.shift.id)
  let ts = start
  while (ts <= end) {
    let best: Stretch | null = null
    for (const stretch of stretches)
      if (stretch.from <= ts && stretch.to >= ts && better(stretch, best))
        best = stretch
    if (!best) {
      for (const stretch of stretches)
        if (
          stretch.from > ts &&
          stretch.from <= end &&
          (best === null ||
            stretch.from < best.from ||
            (stretch.from === best.from && better(stretch, best)))
        )
          best = stretch
      if (!best) break
      ts = best.from
    }
    pieces.push({ source: best, from: ts, to: upTo(best, end) })
    ts = best.to + 1
  }
  return pieces
}

const causeOf = (ended: Stretch["ended"] | undefined): GapCause =>
  ended === null || ended === undefined || ended === "unfollow"
    ? "restart"
    : ended

/** The lines of one stream's hour as one list. For an hour that is known to be small. */
export function joinHour(
  stream: string,
  hour: string,
  shifts: readonly ShiftLines[],
  carry: Carry | null
): string[] {
  const blockOf = (lines: readonly string[]): Block[] => [
    { count: lines.length, read: () => lines },
  ]
  const blocks = shifts.map((shift) => ({
    ...shift,
    lines: blockOf(shift.lines),
    later: blockOf(shift.later),
  }))
  const joined: string[] = []
  for (const lines of joinBlocks(stream, hour, blocks, carry))
    for (const line of lines) joined.push(line)
  return joined
}

/**
 * The lines of one stream's hour, joined from its shifts: a header first, an
 * `end` line last, each without its line break. `carry` is what the hour before
 * left, null when there is no file for it.
 *
 * They come some at a time. Often there are none, because the join is still at
 * work: whoever asks can let others have a turn before asking again.
 */
export function* joinBlocks(
  stream: string,
  hour: string,
  shifts: readonly ShiftBlocks[],
  carry: Carry | null
): Generator<readonly string[], void> {
  const kind = kindOf(stream)
  const start = hourStart(hour)
  const end = start + HOUR - 1
  const unpacked = new Unpacked(UNPACKED)
  const views: View[] = []
  for (const shift of [...shifts].sort((a, b) => (a.shift < b.shift ? -1 : 1)))
    views.push(yield* viewOf(shift, kind, start, unpacked))
  const out = new Out(start, views)
  const put = (seenTs: number, order: number, line: Line): void => {
    out.say(seenTs, order, JSON.stringify(line))
  }
  const gapId = (scope: string, ts: number): string =>
    `${stream}-${ts}-${scope === WHOLE ? "all" : scope}`
  const gapLine = (
    seenTs: number,
    gap: OpenGap,
    carried = false
  ): LineOf<"gap"> => ({
    t: "gap",
    ts: null,
    seenTs,
    id: gap.id,
    cause: gap.cause,
    fromTs: gap.fromTs,
    ...(gap.scope !== undefined && { scope: gap.scope }),
    ...(carried && { carried: true as const }),
  })
  const resume = (seenTs: number, id: string): LineOf<"resume"> => ({
    t: "resume",
    ts: null,
    seenTs,
    id,
    toTs: seenTs,
  })
  const carried = (scope: string): OpenGap | undefined =>
    carry?.gaps.find((gap) => (gap.scope ?? WHOLE) === scope)
  const allOf = (pick: (view: View) => Stretch[] | undefined): Stretch[] =>
    views.flatMap((view) => pick(view) ?? [])
  /** The gap that begins where `stretches` stop covering `ts - 1`. */
  const lost = (
    scope: string,
    ts: number,
    stretches: readonly Stretch[]
  ): OpenGap => ({
    id: gapId(scope, ts),
    cause: causeOf(stretches.find(({ to }) => to === ts - 1)?.ended),
    fromTs: ts - 1,
    ...(scope !== WHOLE && { scope }),
  })

  put(start, FIRST, {
    t: "header",
    ts: null,
    seenTs: start,
    format: FORMAT,
    stream,
    hour,
    recorder: RECORDER,
    bookPrices: "yes",
    sealedUntilTs: sealedUntil(hour),
  })

  // Trades, news and index readings: each once, from the shift that heard it first.
  const first = new Map<string, { view: View; heard: Heard }>()
  for (const view of views)
    for (const heard of view.heard) {
      if (carry?.seen.has(heard.key)) continue
      const known = first.get(heard.key)
      if (!known || heard.seenTs < known.heard.seenTs)
        first.set(heard.key, { view, heard })
    }
  for (const { view, heard } of first.values())
    out.copy(heard.seenTs, USUAL, view, heard.line)

  /**
   * Gaps of something that is whole when any shift has it whole. Returns the
   * moments a gap line was written at.
   */
  const gapsOf = (
    scope: string,
    stretches: readonly Stretch[],
    options: { order: number; always?: boolean }
  ): Set<number> => {
    const whole = unionOf(stretches)
    const begun = new Set<number>()
    let open: string | null = null
    const isWhole = covers(whole, start)
    const old = carried(scope)
    if (carry === null && (options.always || !isWhole)) {
      // Nothing before this file is known.
      const gap: OpenGap = {
        id: restartGapId(null, scope),
        cause: "restart",
        fromTs: null,
        ...(scope !== WHOLE && { scope }),
      }
      put(start, options.order, gapLine(start, gap))
      begun.add(start)
      if (isWhole) put(start, AFTER, resume(start, gap.id))
      else open = gap.id
    } else if (!isWhole) {
      const gap = old ?? {
        ...lost(scope, start, []),
        cause: "restart" as const,
      }
      put(start, options.order, gapLine(start, gap, old !== undefined))
      begun.add(start)
      open = gap.id
    }
    for (const span of whole) {
      // Open is the gap before this span: the one the file began with, or the one after the last span.
      if (open !== null) put(span.from, AFTER, resume(span.from, open))
      if (span.to >= end) break
      const gap = lost(scope, span.to + 1, stretches)
      put(span.to + 1, options.order, gapLine(span.to + 1, gap))
      begun.add(span.to + 1)
      open = gap.id
    }
    return begun
  }

  if (kind === "index") {
    const coins = new Set([
      ...views.flatMap((view) => [...view.whole.keys()]),
      ...(carry?.scopes ?? []),
    ])
    for (const gap of carry?.gaps ?? [])
      if (gap.scope !== undefined) coins.add(gap.scope)
    for (const coin of [...coins].sort())
      gapsOf(
        coin,
        allOf((view) => view.whole.get(coin)),
        { order: USUAL }
      )
    yield* out.inOrder()
    return
  }

  if (kind === "spot") {
    const keys = new Set([
      ...views.flatMap((view) => [...view.kept.keys()]),
      // One that never sent a price has its gap only.
      ...views.flatMap((view) => [...view.whole.keys()]),
      ...(carry?.scopes ?? []),
    ])
    for (const gap of carry?.gaps ?? [])
      if (gap.scope !== undefined) keys.add(gap.scope)
    for (const key of [...keys].sort()) {
      const stretches = allOf((view) => view.kept.get(key)?.known)
      gapsOf(key, stretches, { order: USUAL })
      let halted = carry?.halted.get(key) ?? null
      for (const piece of chainOf(stretches, start, end)) {
        const { shift } = piece.source
        const kept = shift.kept.get(key)
        if (!kept) continue
        const { lines, halts } = kept
        const isFresh = piece.from === piece.source.from
        let at = 0
        for (; at < lines.length; at++) {
          const seenTs = shift.seen.at(lines.at(at))
          if (isFresh ? seenTs >= piece.from : seenTs > piece.from) break
        }
        const last = at > 0 ? lines.at(at - 1) : null
        /** What this shift itself said last. */
        let state: string | null = null
        for (const [line, why] of halts)
          if (last !== null && line <= last) state = why
        const sayHalt = (seenTs: number): void => {
          if (state === halted) return
          const [venue = "", coin = ""] = key.split(":")
          put(seenTs, AFTER, {
            t: "halt",
            ts: null,
            seenTs,
            venue,
            coin,
            halted: state,
          })
          halted = state
        }
        if (!isFresh) {
          // Taking over in mid-flight: say how things stand with this shift.
          sayHalt(piece.from)
          // A price from before a halt says nothing any more.
          if (last !== null && !halts.has(last)) {
            const quote = readLine(shift.texts.at(last))
            put(piece.from, AFTER, { ...quote, seenTs: piece.from })
          }
        }
        for (; at < lines.length; at++) {
          const line = lines.at(at)
          const seenTs = shift.seen.at(line)
          if (seenTs > piece.to) break
          const why = halts.get(line)
          if (why !== undefined) halted = state = why
          // A price of a shift that knows of no halt shows that the halt is over.
          else if (state === null) sayHalt(seenTs)
          out.copy(seenTs, AFTER, shift, line)
        }
        yield NOTHING
      }
    }
    yield* out.inOrder()
    return
  }

  // The contracts.
  const whole = allOf((view) => view.whole.get(WHOLE))
  const wholeGaps = gapsOf(WHOLE, whole, { order: WHOLE_GAP, always: true })

  // News about markets is whole when a shift that is whole has heard all of it.
  const wholeSpans = unionOf(whole)
  const newsSpans = unionOf(
    views.flatMap((view) =>
      overlapOf(view.whole.get(WHOLE) ?? [], view.whole.get(NEWS) ?? [])
    )
  )
  {
    const news = allOf((view) => view.whole.get(NEWS))
    let open: string | null = null
    const old = carried(NEWS)
    if (old && !covers(newsSpans, start)) {
      put(start, USUAL, gapLine(start, old, true))
      open = old.id
    }
    let from = start
    for (const span of [...newsSpans, { from: end + 1, to: end + 1 }]) {
      // From `from` to just before this span nobody had all the news.
      const missing = { from, to: span.from - 1 }
      from = span.to + 1
      if (missing.to >= missing.from && open === null) {
        const [said] = overlapOf([missing], wholeSpans)
        if (said) {
          const gap = lost(NEWS, said.from, news)
          put(said.from, USUAL, gapLine(said.from, gap))
          open = gap.id
        }
      }
      if (open !== null && span.from <= end) {
        put(span.from, AFTER, resume(span.from, open))
        open = null
      }
    }
  }

  const tickers = new Set(
    views.flatMap((view) => [...view.kept.keys(), ...view.follows.keys()])
  )
  /** The books that have to be written out. They are made last, all of a shift in one pass. */
  const copies: BookCopy[] = []
  const isAlive = (ts: number): boolean =>
    views.some((view) => view.firstTs <= ts && ts <= view.toTs)

  for (const ticker of [...tickers].sort()) {
    // Which markets are recorded: said when the first shift takes one up and when the last lets go.
    const follows = allOf((view) => view.follows.get(ticker))
    let isFollowed = carry?.followed.has(ticker) ?? false
    for (const span of unionOf(follows)) {
      if (!isFollowed) {
        const source = follows.find(({ from }) => from === span.from)
        const line = source?.shift.followLines.get(source.line)
        if (line) put(span.from, FIRST, { ...line, seenTs: span.from })
        isFollowed = true
      }
      if (span.to < end && isAlive(span.to + 1)) {
        put(span.to + 1, AFTER, {
          t: "unfollow",
          ts: null,
          seenTs: span.to + 1,
          ticker,
        })
        isFollowed = false
      }
    }
    const followSpans = unionOf(follows)

    const stretches = allOf((view) => view.kept.get(ticker)?.known)
    const pieces = chainOf(stretches, start, end)
    let open: string | null = null
    let before: Stretch | null = null
    let reached = start - 1
    let wasKnown = carry?.known.has(ticker) ?? false

    /** Nobody knows the book from `ts` on. Returns the gap that says so, if one is needed. */
    const lose = (ts: number): string | null => {
      if (ts > end) return null
      const old = ts === start ? carried(ticker) : undefined
      if (old && follows.length > 0) {
        put(start, USUAL, gapLine(start, old, true))
        return old.id
      }
      // A gap of the whole stream says it for every market, and a market nobody records needs no gap.
      if (!wasKnown || wholeGaps.has(ts) || !covers(followSpans, ts))
        return null
      const gap: OpenGap = {
        id: gapId(ticker, ts),
        cause: causeOf(before?.ended),
        fromTs: ts - 1,
        scope: ticker,
      }
      put(ts, USUAL, gapLine(ts, gap))
      return gap.id
    }

    for (const piece of pieces) {
      if (piece.from > reached + 1) open = lose(reached + 1)
      const { shift } = piece.source
      const lines = shift.kept.get(ticker)?.lines
      if (!lines) continue
      const first = lines.firstFrom(piece.source.line)
      const copy: BookCopy = {
        shift,
        ticker,
        lines,
        at: first,
        replay: replayBooks(),
        asked: [],
      }
      /** Leaves room for the shift's own copy of the book after everything it heard up to `ts`. */
      const putBook = (
        ts: number,
        order: number,
        src: "checkpoint" | "handover"
      ): void => {
        copy.asked.push({ ts, src, room: out.leaveRoom(ts, order) })
      }

      // A gap of the whole stream empties every book. Where this one is still known, it is said again.
      const again = [...wholeGaps]
        .filter((ts) => ts > piece.from && ts <= piece.to)
        .sort((x, y) => x - y)
      let at: number
      const afterGap = wholeGaps.has(piece.from)
      const said = afterGap ? AFTER : USUAL
      if (piece.from === piece.source.from && !afterGap) {
        // The shift's own first book of this stretch, as it was recorded.
        out.copy(piece.from, USUAL, shift, lines.at(first))
        at = first + 1
      } else {
        putBook(
          piece.from,
          said,
          piece.from === start ? "checkpoint" : "handover"
        )
        at = first
        while (at < lines.length && shift.seen.at(lines.at(at)) <= piece.from)
          at += 1
      }
      if (open !== null) {
        put(piece.from, said, resume(piece.from, open))
        open = null
      }
      for (; at < lines.length; at++) {
        const line = lines.at(at)
        const seenTs = shift.seen.at(line)
        if (seenTs > piece.to) break
        while (again.length > 0 && (again[0] ?? 0) < seenTs)
          putBook(again.shift() ?? 0, AFTER, "handover")
        out.copy(seenTs, USUAL, shift, line)
      }
      for (const ts of again) putBook(ts, AFTER, "handover")
      if (copy.asked.length > 0) copies.push(copy)
      reached = piece.to
      before = piece.source
      wasKnown = true
      yield NOTHING
    }
    if (reached < end) lose(reached + 1)
  }

  for (const view of views)
    yield* fillBooks(
      view,
      copies.filter(({ shift }) => shift === view),
      out
    )
  yield* out.inOrder()
}

/** Copies of one order book, as one shift knew it at some moments of a stretch. */
interface BookCopy {
  shift: View
  ticker: string
  /** The shift's lines about this book, and which of them is next. */
  lines: Column
  at: number
  replay: BookReplay
  /** The moments that are still to be written, first to last, and where they go. */
  asked: { ts: number; src: "checkpoint" | "handover"; room: number }[]
}

/** Reads a shift's lines once more and writes every copy of a book that was asked for. */
function* fillBooks(
  view: View,
  copies: readonly BookCopy[],
  out: Out
): Generator<readonly string[], void> {
  const write = ({ ticker, replay, asked }: BookCopy): void => {
    const next = asked.shift()
    if (!next) return
    const { ts, src, room } = next
    const book = replay.book(ticker)
    if (!book)
      throw new Error(
        `The shift ${view.id} has no order book of ${ticker} at ${ts}, where it was said to know it.`
      )
    const whole = replay.whole(ticker)
    const side = (levels: typeof book.bids): string[][] =>
      levels.map(({ price, qty }) => [
        formatPriceWire(price),
        formatQtyWire(qty),
      ])
    const line: Line = {
      t: "snapshot",
      ts: book.ts,
      seenTs: ts,
      sentTs: null,
      seq: null,
      msg: {
        market_ticker: ticker,
        // Changes up to this clock can still follow, and the book has them.
        ...(whole && { clock: whole.clock }),
        yes_dollars_fp: side(book.bids),
        no_dollars_fp: side(book.asks),
      },
      src,
      shift: view.id,
    }
    out.fill(room, JSON.stringify(line))
  }

  const { blocks, starts } = view.texts
  let steps = 0
  for (const [n, block] of blocks.entries()) {
    const [from, to] = [starts[n] ?? 0, starts[n + 1] ?? 0]
    const due = copies.filter(
      ({ asked, at, lines }) =>
        asked.length > 0 && at < lines.length && lines.at(at) < to
    )
    if (due.length === 0) continue
    const texts = block.read()
    for (const copy of due)
      for (; copy.at < copy.lines.length; copy.at++) {
        const line = copy.lines.at(copy.at)
        const seenTs = view.seen.at(line)
        while ((copy.asked[0]?.ts ?? Infinity) < seenTs) write(copy)
        if (line >= to || copy.asked.length === 0) break
        copy.replay.apply(readLine(texts[line - from] ?? ""))
        steps += 1
        if (steps % STEP === 0) yield NOTHING
      }
    yield NOTHING
  }
  for (const copy of copies) while (copy.asked.length > 0) write(copy)
}

/** The lines of the file, in the order they were found. They are put into order at the end. */
class Out {
  private readonly seen = new Column("any")
  private readonly order = new Column("whole")
  /** Which shift a line is copied from, by its place in `views`. -1 for a line that was made here. */
  private readonly from = new Column("whole")
  /** The number of the line in that shift, or in `made`. */
  private readonly line = new Column("whole")
  private readonly made: string[] = []
  private readonly places: Map<View, number>

  constructor(
    private readonly start: number,
    private readonly views: readonly View[]
  ) {
    this.places = new Map(views.map((view, i) => [view, i]))
  }

  private add(seenTs: number, order: number, from: number, line: number): void {
    this.seen.push(seenTs)
    this.order.push(order)
    this.from.push(from)
    this.line.push(line)
  }

  /** A line exactly as a shift recorded it. */
  copy(seenTs: number, order: number, view: View, line: number): void {
    this.add(seenTs, order, this.places.get(view) ?? 0, line)
  }

  /** A line that was made here. */
  say(seenTs: number, order: number, text: string): void {
    this.add(seenTs, order, -1, this.made.push(text) - 1)
  }

  /** Keeps the place of a line that is made later. */
  leaveRoom(seenTs: number, order: number): number {
    this.say(seenTs, order, "")
    return this.made.length - 1
  }

  fill(room: number, text: string): void {
    this.made[room] = text
  }

  /** All lines in the order they arrived, some at a time, and the line that closes the file. */
  *inOrder(): Generator<readonly string[], void> {
    const { length } = this.seen
    // First by the second they arrived in. Then every second by itself, which takes no time.
    // Whatever is stamped outside the hour goes with its first or its last second.
    const secondOf = (i: number): number => {
      const second = Math.floor((this.seen.at(i) - this.start) / 1_000)
      return Math.min(Math.max(second, 0), HOUR / 1_000)
    }
    const ends = new Int32Array(HOUR / 1_000 + 2)
    for (let i = 0; i < length; i++) {
      const next = secondOf(i) + 1
      ends[next] = (ends[next] ?? 0) + 1
    }
    for (let second = 1; second < ends.length; second++)
      ends[second] = (ends[second] ?? 0) + (ends[second - 1] ?? 0)
    yield NOTHING
    const free = ends.slice()
    const bySecond = new Int32Array(length)
    for (let i = 0; i < length; i++) {
      const second = secondOf(i)
      const place = free[second] ?? 0
      bySecond[place] = i
      free[second] = place + 1
    }
    yield NOTHING

    let lines: string[] = []
    for (let second = 0; second + 1 < ends.length; second++) {
      const some = bySecond
        .subarray(ends[second], ends[second + 1])
        .toSorted(
          (a, b) =>
            this.seen.at(a) - this.seen.at(b) ||
            this.order.at(a) - this.order.at(b) ||
            a - b
        )
      for (const i of some) {
        const [from, line] = [this.from.at(i), this.line.at(i)]
        const text =
          from < 0 ? this.made[line] : this.views[from]?.texts.at(line)
        lines.push(text ?? "")
        if (lines.length === STEP) {
          yield lines
          lines = []
        }
      }
    }
    const end: Line = {
      t: "end",
      ts: null,
      seenTs: this.start + HOUR,
      lines: length,
    }
    yield [...lines, JSON.stringify(end)]
  }
}
