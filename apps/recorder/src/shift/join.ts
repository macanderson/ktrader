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

interface Out {
  seenTs: number
  order: number
  text: string
}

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

/** One shift's lines, read once. */
interface View {
  id: string
  texts: string[]
  /** When each line arrived. */
  seen: number[]
  /** The first moment the shift says anything about. */
  firstTs: number
  /** The last moment its stored lines are complete for. */
  toTs: number
  /** Order books by market, exchange prices by "exchange:coin": their lines, and when they were known. */
  kept: Map<string, { lines: number[]; known: Stretch[] }>
  follows: Map<string, Stretch[]>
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

/** Reads a finished hour for what the next one has to know. */
export async function carryOf(
  lines: Iterable<Line> | AsyncIterable<Line>
): Promise<Carry> {
  const replay = replayBooks()
  const followed = new Set<string>()
  const gaps = new Map<string, OpenGap>()
  const seen = new Set<string>()
  const halted = new Map<string, string>()
  const scopes = new Set<string>()
  let kind: Kind = "contracts"
  for await (const line of lines) {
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
      case "trade":
      case "market":
      case "stop":
      case "end":
    }
  }
  return {
    followed,
    known: new Set(replay.tickers()),
    gaps: [...gaps.values()],
    seen,
    halted,
    scopes,
  }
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
function viewOf(input: ShiftLines, kind: Kind, start: number): View {
  const texts = [...input.lines, ...input.later]
  const end = start + HOUR - 1
  const view: View = {
    id: input.shift,
    texts,
    seen: [],
    firstTs: Math.max(start, input.startedTs),
    toTs: input.toTs,
    kept: new Map(),
    follows: new Map(),
    whole: new Map(),
    heard: [],
  }
  /** A shift that began before the hour was whole at its start, unless a line says otherwise. */
  const wasRunning = input.startedTs < start
  const replay = replayBooks()
  const scopeOf = new Map<string, string>()
  const keptOf = (key: string): { lines: number[]; known: Stretch[] } => {
    let kept = view.kept.get(key)
    if (!kept) view.kept.set(key, (kept = { lines: [], known: [] }))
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

  texts.forEach((text, i) => {
    const line = readLine(text)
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
        if (key !== null && i < input.lines.length)
          view.heard.push({ key, seenTs, line: i })
        return
      }
      case "spot":
      case "halt": {
        const key = `${line.venue}:${line.coin}`
        keptOf(key).lines.push(i)
        wholeOf(key)
        return
      }
      case "header":
      case "stop":
      case "end":
    }
  })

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

/**
 * The lines of one stream's hour, joined from its shifts: a header first, an
 * `end` line last, each without its line break. `carry` is what the hour before
 * left, null when there is no file for it.
 */
export function joinHour(
  stream: string,
  hour: string,
  shifts: readonly ShiftLines[],
  carry: Carry | null
): string[] {
  const kind = kindOf(stream)
  const start = hourStart(hour)
  const end = start + HOUR - 1
  const views = [...shifts]
    .sort((a, b) => (a.shift < b.shift ? -1 : 1))
    .map((shift) => viewOf(shift, kind, start))
  const out: Out[] = []
  const put = (seenTs: number, order: number, line: Line | string): void => {
    out.push({
      seenTs,
      order,
      text: typeof line === "string" ? line : JSON.stringify(line),
    })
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
    put(heard.seenTs, USUAL, view.texts[heard.line] ?? "")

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
    return finish(out, start)
  }

  if (kind === "spot") {
    const keys = new Set([
      ...views.flatMap((view) => [...view.kept.keys()]),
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
        const lines = shift.kept.get(key)?.lines ?? []
        const isFresh = piece.from === piece.source.from
        let at = lines.findIndex((line) => {
          const seenTs = shift.seen[line] ?? 0
          return isFresh ? seenTs >= piece.from : seenTs > piece.from
        })
        if (at < 0) at = lines.length
        if (!isFresh) {
          // Taking over in mid-flight: say how things stand with this shift.
          let quote: LineOf<"spot"> | null = null
          let state: string | null = null
          for (const line of lines.slice(0, at)) {
            const read = readLine(shift.texts[line] ?? "")
            if (read.t === "halt") {
              state = read.halted
              quote = null
            } else if (read.t === "spot") quote = read
          }
          if (state !== halted) {
            const [venue = "", coin = ""] = key.split(":")
            put(piece.from, AFTER, {
              t: "halt",
              ts: null,
              seenTs: piece.from,
              venue,
              coin,
              halted: state,
            })
            halted = state
          }
          if (quote) put(piece.from, AFTER, { ...quote, seenTs: piece.from })
        }
        for (; at < lines.length; at++) {
          const line = lines[at] ?? 0
          const seenTs = shift.seen[line] ?? 0
          if (seenTs > piece.to) break
          const text = shift.texts[line] ?? ""
          if (text.startsWith('{"t":"halt"')) {
            const read = readLine(text)
            if (read.t === "halt") halted = read.halted
          }
          put(seenTs, AFTER, text)
        }
      }
    }
    return finish(out, start)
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
  const isAlive = (ts: number): boolean =>
    views.some((view) => view.firstTs <= ts && ts <= view.toTs)

  for (const ticker of [...tickers].sort()) {
    // Which markets are recorded: said when the first shift takes one up and when the last lets go.
    const follows = allOf((view) => view.follows.get(ticker))
    let isFollowed = carry?.followed.has(ticker) ?? false
    for (const span of unionOf(follows)) {
      if (!isFollowed) {
        const source = follows.find(({ from }) => from === span.from)
        const text = source?.shift.texts[source.line]
        if (text !== undefined) {
          const line = readLine(text)
          put(span.from, FIRST, { ...line, seenTs: span.from })
        }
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
      const lines = shift.kept.get(ticker)?.lines ?? []
      /** The shift's own copy of the book after everything it heard up to `ts`. */
      const bookAt = (
        ts: number,
        src: "checkpoint" | "handover"
      ): { line: Line; next: number } => {
        const replay = replayBooks()
        let next = lines.indexOf(piece.source.line)
        for (; next < lines.length; next++) {
          const line = lines[next] ?? 0
          if ((shift.seen[line] ?? 0) > ts) break
          replay.apply(readLine(shift.texts[line] ?? ""))
        }
        const book = replay.book(ticker)
        if (!book)
          throw new Error(
            `The shift ${shift.id} has no order book of ${ticker} at ${ts}, where it was said to know it.`
          )
        const side = (levels: typeof book.bids): string[][] =>
          levels.map(({ price, qty }) => [
            formatPriceWire(price),
            formatQtyWire(qty),
          ])
        return {
          next,
          line: {
            t: "snapshot",
            ts: book.ts,
            seenTs: ts,
            sentTs: null,
            seq: null,
            msg: {
              market_ticker: ticker,
              yes_dollars_fp: side(book.bids),
              no_dollars_fp: side(book.asks),
            },
            src,
            shift: shift.id,
          },
        }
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
        at = lines.indexOf(piece.source.line)
        put(piece.from, USUAL, shift.texts[lines[at] ?? 0] ?? "")
        at += 1
      } else {
        const copy = bookAt(
          piece.from,
          piece.from === start ? "checkpoint" : "handover"
        )
        put(piece.from, said, copy.line)
        at = copy.next
      }
      if (open !== null) {
        put(piece.from, said, resume(piece.from, open))
        open = null
      }
      for (; at < lines.length; at++) {
        const line = lines[at] ?? 0
        const seenTs = shift.seen[line] ?? 0
        if (seenTs > piece.to) break
        while (again.length > 0 && (again[0] ?? 0) < seenTs) {
          const ts = again.shift() ?? 0
          put(ts, AFTER, bookAt(ts, "handover").line)
        }
        put(seenTs, USUAL, shift.texts[line] ?? "")
      }
      for (const ts of again) put(ts, AFTER, bookAt(ts, "handover").line)
      reached = piece.to
      before = piece.source
      wasKnown = true
    }
    if (reached < end) lose(reached + 1)
  }

  return finish(out, start)
}

/** Puts the lines in the order they arrived and closes the file. */
function finish(out: Out[], start: number): string[] {
  const lines = out
    .map((line, i) => ({ ...line, i }))
    .sort((a, b) => a.seenTs - b.seenTs || a.order - b.order || a.i - b.i)
    .map(({ text }) => text)
  const end: Line = {
    t: "end",
    ts: null,
    seenTs: start + HOUR,
    lines: lines.length,
  }
  lines.push(JSON.stringify(end))
  return lines
}
