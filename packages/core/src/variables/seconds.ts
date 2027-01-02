/**
 * Works out the variables second by second. The bot gives it live events, the job gives it the
 * rows of recorded days, and both get the same numbers: it goes by the events and their times
 * alone. Second t is worked out once an event arrives after t, from what had arrived by t.
 *
 * A row comes only when a number changed. A second without one is the same as the row before it.
 * The second in which a market closes is its last: then it is forgotten, and what still arrives of it says nothing.
 *
 * The parts, in this order:
 * - `SecondRow`, `Arrivals`, `Seconds`, `SecondsOptions`: what comes out and what it needs. `Subject`: one market or index.
 * - `variablesOf`: the columns that are worked out.
 * - `createSeconds`: first how far back is remembered, then
 *   - `pastFor`: the asset's past days. What today adds to them is counted in `day-tallies.ts`
 *   - `subjectOf`: makes a market or an index when it is first heard of
 *   - `freshOf`, `finish`, `advance`: the row of a second, and every second that has ended
 *   - `arrived`, `markets`, `take`: one event in, and `recallIndex`: many readings from before
 */
import { FactsHistory, MinuteHistory } from "./contract-history"
import { DayTallies, SubjectCounter } from "./day-tallies"
import { BookHistory, IndexHistory, TradeHistory } from "./history"
import { countValue, dayOf, hourOf, pastOf } from "./past"
import type { DayTally, Past } from "./past"
import { columnOf } from "./registry"
import type { Registry, Variable } from "./registry"
import type { MarketEvent, Stream } from "./events"
import { reachOf } from "./settings"
import { viewsOf } from "./view"

const SECOND = 1_000

export interface SecondRow {
  kind: Variable["of"]
  /** The ticker of the market, or the id of the index. */
  of: string
  /** The end of the second, in ms: all of it is known then. */
  ts: number
  /** In the order of `Seconds.columns` for this kind. */
  raw: (number | null)[]
  /** The same against the asset's own past: what a model reads. Null also while there is no past. */
  value: (number | null)[]
}

/** How often an input was there at the age that the settings state. */
export interface Arrivals {
  /** Events with a time of their own. */
  all: number
  /** Those that arrived later than that: a second went without them. */
  late: number
}

export type IndexReading = Extract<MarketEvent, { type: "index" }>

export interface Seconds {
  /** The columns of a row, by what it is of. */
  columns: Readonly<Record<Variable["of"], readonly string[]>>
  /** Takes the next event and returns the seconds that ended before it. */
  hear(event: MarketEvent): SecondRow[]
  /** The same without an event: nothing more will arrive with a time of arrival before `now`. */
  advance(now: number): SecondRow[]
  /**
   * Asks `tallies` again, which is otherwise asked once a day: for tallies that were not there in time. The seconds that
   * ended before `now` are finished without them and returned. From `now` on the numbers are those of a reader that had
   * them all along. Left out, `asset` is every one.
   */
  renewPast(now: number, asset?: string): SecondRow[]
  /**
   * Takes readings of indexes from before this reader began, or from a time in which it missed some, the oldest first. The
   * seconds that ended before `now` are finished without them and returned. From `now` on the numbers of every index and
   * of the markets that settle on one are those of a reader that had heard these readings when they arrived: give each
   * with its own `seenTs`. So a span of a day is known at once after a restart. They are no sign of how late readings are,
   * and `arrivals` leaves them out. Throws for one that had not arrived by `now`.
   */
  recallIndex(now: number, readings: readonly IndexReading[]): SecondRow[]
  /** The numbers of one market or index as they stand now. Null when it is not known. */
  latest(of: string): SecondRow | null
  arrivals(): Record<Stream, Arrivals>
  /**
   * What the days so far were like, by asset and day. A day is finished, and may be saved, with
   * the first second after it. Throws when nobody counts them (`SecondsOptions.makesTallies`).
   */
  tallies(asset?: string): DayTally[]
}

export interface SecondsOptions {
  registry: Registry
  /**
   * The saved tallies of an asset, asked for once a day (`pastAgeSeconds`) and by `Seconds.renewPast`. The job answers with
   * its own (`Seconds.tallies`), too. The bot never may: it has seen a part of the day.
   */
  tallies: (asset: string) => readonly DayTally[]
  /**
   * When a market closes, in ms: `closeOf` of `@ktrader/kalshi/tickers`, for the bot and the job alike. Null when its
   * ticker does not say. Such a market is kept until `end`, and has a row an hour after its close, too.
   */
  closeOf: (ticker: string) => number | null
  /**
   * The columns to work out (`columnOf`), for who reads no others, such as a bot with one model. `Registry.id` and the saved
   * tallies stay those of the whole registry, and each column has the same number as with all of them. Rows hold these
   * alone, in the order of the registry, and come when one of these changed. No tallies are made.
   */
  only?: readonly string[]
  /**
   * False when nobody reads `Seconds.tallies`, as in a bot: then nothing is counted for them. Left out, they are made
   * unless `only` is there, because a day without the other columns must never be saved under this id.
   */
  makesTallies?: boolean
  /**
   * The first second that is worked out, in ms. What is heard from before it only becomes known, each thing at its own time,
   * so from here on the numbers are those of a reader that ran all along. For events that reach far back, such as the
   * listings of a month, without working out the month. Left out, it is the second after the first event.
   */
  startTs?: number
}

interface Subject {
  of: string
  /** Its last second. Infinity for an index, and for a market whose close nobody knows. */
  closeTs: number
  kind: Variable["of"]
  /** Whose past it is read against: the series, or the index itself. */
  asset: string
  book: BookHistory
  trades: TradeHistory
  index: IndexHistory
  facts: FactsHistory | null
  minutes: MinuteHistory | null
  /** Since when its trades are complete. Infinity while they are not. */
  since: number
  /** When it was last heard of: a change, a trade, a reading, or news about the line. Its seconds count for "usual" by this. */
  heardTs: number
  /** The same with what does not count for "usual", such as a block trade. Long after it no number can change. */
  freshTs: number
  /** What its seconds add to the day. Null when nobody reads that. */
  counter: SubjectCounter | null
  /** The hour and the past of the last second that was worked out. With another one the numbers change. */
  hour: number
  past: Past | null
  row: SecondRow
}

/** The series of a ticker: "KXBTC15M-26DEC281015-15" is of KXBTC15M. */
const seriesOf = (ticker: string): string => ticker.split("-", 1)[0] ?? ticker

/** The variables of these columns, in the order of the registry. */
function variablesOf(
  { id, variables }: Registry,
  only?: readonly string[]
): readonly Variable[] {
  if (only === undefined) return variables
  const known = new Set(variables.map(columnOf))
  const unknown = only.filter((column) => !known.has(column))
  if (unknown.length > 0)
    throw new Error(
      `The registry has no column ${unknown.join(", ")}. Name columns that it has, or make it with other settings: ${id}.`
    )
  return variables.filter((one) => only.includes(columnOf(one)))
}

export function createSeconds({
  registry,
  tallies: saved,
  closeOf,
  only,
  makesTallies = only === undefined,
  startTs,
}: SecondsOptions): Seconds {
  if (makesTallies && only !== undefined)
    throw new Error(
      "Tallies with a part of the columns cannot be saved for the whole registry. Leave out `only` or `makesTallies`."
    )
  const { settings } = registry
  const variables = variablesOf(registry, only)
  const { ageSeconds, pastDays, pastAgeSeconds } = settings
  const kinds = {
    market: variables.filter(({ of }) => of === "market"),
    index: variables.filter(({ of }) => of === "index"),
  }
  const columns = {
    market: kinds.market.map(columnOf),
    index: kinds.index.map(columnOf),
  }
  const reachMs = reachOf(settings)
  const { leadingIndexes = [] } = settings

  const subjects = new Map<string, Subject>()
  const pasts = new Map<string, { day: number; past: Past }>()
  const days = makesTallies ? new DayTallies(registry.id, pastDays) : null
  const arrivals: Record<Stream, Arrivals> = {
    book: { all: 0, late: 0 },
    trades: { all: 0, late: 0 },
    index: { all: 0, late: 0 },
    facts: { all: 0, late: 0 },
    minutes: { all: 0, late: 0 },
  }
  /**
   * Without a variable that reads them they are not taken in, so a registry from before them counts what it counted. Asked
   * of the whole registry and not of `only`: a market is known from its first event on, and a column of its trades has a
   * number from then on, whatever the event was.
   */
  const reads = (stream: Stream): boolean =>
    registry.variables.some(({ inputs }) => inputs[stream] !== undefined)
  const readsFacts = reads("facts")
  const readsMinutes = reads("minutes")
  let allSince = Infinity
  const secondAt = (ts: number): number => Math.ceil(ts / SECOND) * SECOND
  /** The next second to finish. Null before the first event. */
  let next: number | null = startTs === undefined ? null : secondAt(startTs)

  function pastFor(asset: string, day: number): Past {
    const known = pasts.get(asset)
    if (known?.day === day) return known.past
    const past = pastOf(saved(asset), {
      asset,
      day,
      registry: registry.id,
      pastDays,
      bigAbove: settings.bigAbove,
      smallBelow: settings.smallBelow,
    })
    pasts.set(asset, { day, past })
    return past
  }

  /** Null for a market that had closed when the event arrived. */
  function subjectOf(
    of: string,
    kind: Variable["of"],
    seenTs: number
  ): Subject | null {
    const known = subjects.get(of)
    // It can be there for a moment after its close: until the next second ends.
    if (known) return seenTs > known.closeTs ? null : known
    const closeTs = (kind === "market" ? closeOf(of) : null) ?? Infinity
    if (seenTs > closeTs) return null
    const none = columns[kind].map(() => null)
    const asset = kind === "market" ? seriesOf(of) : of
    const added: Subject = {
      of,
      closeTs,
      kind,
      asset,
      book: new BookHistory(reachMs.market),
      trades: new TradeHistory(of, reachMs.market),
      index: new IndexHistory(reachMs.index),
      facts: kind === "market" ? new FactsHistory() : null,
      minutes: kind === "market" ? new MinuteHistory() : null,
      since: allSince,
      heardTs: -Infinity,
      freshTs: -Infinity,
      counter: days && new SubjectCounter(days, asset, kind),
      hour: -1,
      past: null,
      row: { kind, of, ts: 0, raw: none, value: none },
    }
    subjects.set(of, added)
    return added
  }

  /**
   * When something was last heard that can change its numbers at `t`. Those of an index change with the ones that lead,
   * too, and those of a market whose facts are known change with the clock and its index from its open to its close.
   */
  function freshOf(
    { kind, freshTs, heardTs, facts }: Subject,
    t: number
  ): number {
    const own = facts?.at(t)
    if (own && t >= own.openTs && t <= own.closeTs + reachMs.market) return t
    const others = kind === "index" ? leadingIndexes : []
    return Math.max(
      ...[freshTs, heardTs],
      ...others.map((id) => subjects.get(id)?.heardTs ?? -Infinity)
    )
  }

  /** The row of second `t`. Null when nothing changed. */
  function finish(subject: Subject, t: number): SecondRow | null {
    // All that is looked at lies before this, so nothing can change any more.
    const reach = reachMs[subject.kind]
    const isQuiet = t - freshOf(subject, t) > reach
    // The last millisecond of the second says which hour and day it is of.
    const [day, hour] = [dayOf(t - 1), hourOf(t - 1)]
    const { asset, kind, book, trades, index, since: tradesSince } = subject
    const past = pastFor(asset, dayOf(t - 1 - pastAgeSeconds * SECOND))
    if (isQuiet && hour === subject.hour && past === subject.past) return null
    subject.hour = hour
    subject.past = past
    const view = viewsOf({
      t,
      hour,
      past,
      book,
      trades,
      tradesSince,
      index,
      facts: subject.facts,
      minutes: subject.minutes,
      indexReachMs: reachMs.index,
      indexOf: (id) => {
        const other = subjects.get(id)
        return other?.kind === "index" ? other.index : null
      },
    })
    const counter =
      t - subject.heardTs > reach ? null : (subject.counter?.at(day) ?? null)
    const row: SecondRow = {
      kind,
      of: subject.of,
      ts: t,
      raw: [],
      value: [],
    }
    kinds[kind].forEach((variable, i) => {
      const column = columns[kind][i] ?? ""
      const raw = variable.raw(view(column, variable.inputs))
      row.raw.push(raw)
      if (raw === null || variable.unit === "itself") {
        row.value.push(raw)
        return
      }
      if (counter) countValue(counter, hour, column, raw)
      const usual = past.usual(column, hour)
      row.value.push(usual === null ? null : raw / usual)
    })
    const { raw, value } = subject.row
    const isSame =
      row.raw.every((one, i) => one === raw[i]) &&
      row.value.every((one, i) => one === value[i])
    subject.row = row
    return isSame ? null : row
  }

  /** Finishes every second that ended before `now`. */
  function advance(now: number): SecondRow[] {
    const rows: SecondRow[] = []
    next ??= secondAt(now)
    for (; next < now; next += SECOND)
      for (const subject of subjects.values()) {
        // A map may lose an entry while it is walked through.
        if (next > subject.closeTs) subjects.delete(subject.of)
        else {
          const row = finish(subject, next)
          if (row) rows.push(row)
        }
      }
    return rows
  }

  function arrived(stream: Stream, ts: number, seenTs: number): void {
    arrivals[stream].all += 1
    if (seenTs - ts > (ageSeconds[stream] ?? 0) * SECOND)
      arrivals[stream].late += 1
  }

  /** The markets a message is about, without those that have closed. */
  const markets = (
    tickers: readonly string[] | null,
    seenTs: number
  ): Subject[] =>
    tickers
      ? tickers.flatMap((ticker) => subjectOf(ticker, "market", seenTs) ?? [])
      : [...subjects.values()].filter(({ kind }) => kind === "market")

  /** Takes the event and returns those that it says something new about. */
  function take(event: MarketEvent): Subject[] {
    const { seenTs } = event
    switch (event.type) {
      case "book": {
        const subject = subjectOf(event.ticker, "market", seenTs)
        return subject?.book.whole(event) ? [subject] : []
      }
      case "change": {
        const subject = subjectOf(event.ticker, "market", seenTs)
        if (!subject) return []
        arrived("book", event.ts, seenTs)
        return subject.book.change(event) ? [subject] : []
      }
      case "print": {
        const { print } = event
        const subject = subjectOf(print.ticker, "market", seenTs)
        if (subject && print.block) {
          // Off the book: no order, and no sign that somebody trades the market now.
          if (subject.trades.addBlock(print, seenTs)) subject.freshTs = seenTs
          return []
        }
        const change = subject?.trades.add(print, seenTs)
        if (!subject || !change) return []
        arrived("trades", print.ts, seenTs)
        subject.counter?.order(change, seenTs)
        return [subject]
      }
      case "index": {
        const subject = subjectOf(event.index, "index", seenTs)
        if (!subject?.index.add(event.ts, event.value, seenTs)) return []
        arrived("index", event.ts, seenTs)
        return [subject]
      }
      case "facts": {
        if (!readsFacts) return []
        const subject = subjectOf(event.ticker, "market", seenTs)
        if (subject?.facts?.add(event)) {
          arrived("facts", event.ts, seenTs)
          // No sign that somebody trades the market now.
          subject.freshTs = seenTs
        }
        return []
      }
      case "minute": {
        if (!readsMinutes) return []
        const subject = subjectOf(event.ticker, "market", seenTs)
        if (subject?.minutes?.add(event.bar)) {
          arrived("minutes", event.bar.endTs, seenTs)
          subject.freshTs = seenTs
        }
        return []
      }
      case "gap": {
        if (event.stream === "facts" && !readsFacts) return []
        const about = markets(event.tickers, seenTs)
        if (event.stream === "book")
          return about.filter(({ book }) => book.lose())
        if (event.stream === "facts") {
          // Like the facts themselves, no sign that somebody trades the market now.
          for (const subject of about)
            if (subject.facts?.lose()) subject.freshTs = seenTs
          return []
        }
        if (event.tickers === null) allSince = Infinity
        const changed = about.filter(({ since }) => since !== Infinity)
        for (const subject of changed) subject.since = Infinity
        return changed
      }
      case "complete": {
        if (event.tickers === null) allSince = Math.min(allSince, seenTs)
        const changed = markets(event.tickers, seenTs).filter(
          ({ since }) => since === Infinity
        )
        for (const subject of changed) subject.since = seenTs
        return changed
      }
      case "end":
        subjects.delete(event.ticker)
        return []
    }
  }

  return {
    columns,
    hear(event) {
      const rows = advance(event.seenTs)
      const { type, seenTs } = event
      for (const subject of take(event)) {
        subject.heardTs = seenTs
        if (type === "change" || type === "print")
          subject.counter?.moved(seenTs)
      }
      return rows
    },
    advance,
    renewPast(now, asset) {
      const rows = advance(now)
      if (asset === undefined) pasts.clear()
      else pasts.delete(asset)
      return rows
    },
    recallIndex(now, readings) {
      const early = readings.find(({ seenTs }) => !(seenTs <= now))
      if (early)
        throw new Error(
          `The reading of ${early.index} at ${early.ts} arrived at ${early.seenTs}, after ${now}: nobody has it yet. Hand over what had arrived, and let the reader hear the rest.`
        )
      const rows = advance(now)
      for (const { index, ts, value, seenTs } of readings) {
        const subject = subjectOf(index, "index", seenTs)
        if (subject?.index.add(ts, value, seenTs))
          subject.heardTs = Math.max(subject.heardTs, seenTs)
      }
      return rows
    },
    latest: (of) => subjects.get(of)?.row ?? null,
    arrivals: () => ({
      book: { ...arrivals.book },
      trades: { ...arrivals.trades },
      index: { ...arrivals.index },
      facts: { ...arrivals.facts },
      minutes: { ...arrivals.minutes },
    }),
    tallies(asset) {
      if (!days)
        throw new Error(
          "These seconds make no tallies: `only` or `makesTallies: false` was given to createSeconds."
        )
      return days.list(asset)
    },
  }
}
