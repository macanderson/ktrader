/**
 * Saves the prices that Kalshi settles its currency, index, yield, metal and oil
 * contracts on, from the charts that it draws of its events. What is kept and how it is
 * read: `../underlying-values.ts`. Which events: `@ktrader/kalshi/underlying-events`.
 *
 * Kalshi does not say for how long it keeps a chart. So every run first reads what is new
 * for each underlying, the newest day first, and then goes back day by day until Kalshi
 * has no more. For what is new it waits its turn like the other jobs that read Kalshi's
 * past. The way back is months of charts, and learning must not wait for them: it reads
 * only while nobody else wants to, a minute at a time.
 *
 * A chart with values is asked for once, and a second time a day later when it broke off
 * before the end of its time. One that is missing is asked for a second time a day later and
 * then noted in its day, so that a market that was closed after all is left alone. One that
 * Kalshi has an error for is asked for once a day for as long as that lasts, and holds up
 * nothing else.
 *
 * Its parts: the limits; `runUnderlyingValues`; `beginDays` and `nextOf`, which say what
 * comes next; `Reading`, which goes through a day; `corrected`, for a day whose hours changed; `weighDay`, which says where the way
 * back ends.
 */
import { tradingStretches } from "@ktrader/core/trading-hours"
import { KalshiError } from "@ktrader/kalshi/rest"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import { UNDERLYING_CHARTS } from "@ktrader/kalshi/underlying-charts"
import type { UnderlyingChart } from "@ktrader/kalshi/underlying-charts"
import {
  chartEventsOf,
  readUnderlyingChart,
} from "@ktrader/kalshi/underlying-events"
import type { ChartEvent, ChartValues } from "@ktrader/kalshi/underlying-events"
import { WireError } from "@ktrader/kalshi/wire"

import {
  DamagedDayError,
  dayNameOf,
  dayStartOf,
  emptyUnderlyingDay,
  knownIn,
  readUnderlyingDay,
  saveUnderlyingDay,
  withUnderlyingValues,
} from "../underlying-values"
import type { DrawnChart, UnderlyingDay } from "../underlying-values"
import {
  DRAWS,
  drawsOf,
  firstDayOf,
  hoursNameOf,
  readUnderlyingsKept,
  saveUnderlyingsKept,
} from "../underlyings-kept"
import type {
  KeptUnderlying,
  UnderlyingsKept,
  WayBack,
} from "../underlyings-kept"
import { sentenceOf } from "./learn"
import { KALSHI_LEASE, takeLease, waitForLease } from "./lease"
import type { Lease } from "./lease"
import { abortAt, reportOf, sleep } from "./report"
import type { JobReport, JobTools } from "./report"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Two and a half minutes at the pace of the jobs (`BULK_PACE`). An hour of trading brings about 40 new charts: the rest goes back in time. */
const MOST_REQUESTS = 300
/** For what is new. Nobody else reads Kalshi's past meanwhile, and a job that waits for its turn gives up after five minutes. */
const TURN_MS = 240 * SECOND
/** A turn of the way back is this short, because learning may want to begin meanwhile. */
const BACK_TURN_MS = 60 * SECOND
/** Before each turn of the way back nobody has the lease for this long: learning asks for it once a minute. */
const BACK_PAUSE_MS = MINUTE
/** How often the way back looks whether the lease is free. */
const LOOK_AGAIN_MS = 10 * SECOND
/** When to ask a second time for a chart that was missing, or that broke off. */
const MISSING_AGAIN_MS = DAY
/** When to ask again after Kalshi answered with an error: soon the first time, and then once a day, because it can be that one event. */
const FAILED_AGAIN_MS = 20 * MINUTE
const STILL_FAILED_AGAIN_MS = DAY
/** After so many trading days in a row without a chart there are no older ones. A week has one chart, so there it takes two. */
const LAST_MISSED_DAYS = 5
const LAST_MISSED_WEEKS = 2
/** After so many failures in a row the rest of the day is left for later, so that the next one is asked about another day. */
const MOST_DAY_FAILURES = 2
/** After so many in a row it is Kalshi. */
const MOST_FAILURES = 3
/** How long to leave Kalshi alone after it asked for fewer requests, on top of the patience of `bulkRest`. */
const PAUSE_MS = 10 * MINUTE
/** How many saved days are read at once when the hours of a row changed. */
const DAYS_AT_ONCE = 10
const END_MARGIN_MS = 15 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND

const EVENT_CHART = "/live_data/events/{event_ticker}"

export interface UnderlyingValuesRequest extends JobTools {
  rest: Pick<KalshiRest, "read">
  rows?: readonly UnderlyingChart[]
  mostRequests?: number
}

export interface UnderlyingValuesDid {
  /** `paused`: Kalshi asked for fewer requests not long ago. */
  state: "up_to_date" | "behind" | "busy" | "paused" | "no_file_storage"
  requests: number
  /** Charts with values. */
  charts: number
  /** Documents that were written: one for each underlying and day. */
  days: number
  /** What went wrong first, in plain words. The run went on when it could. */
  problem: string | null
}

/** `new`: today and yesterday. `old`: the way back, and every older day that is open. */
type Part = "new" | "old"

export async function runUnderlyingValues(
  request: UnderlyingValuesRequest
): Promise<JobReport<UnderlyingValuesDid>> {
  const { store, clock, rows = UNDERLYING_CHARTS } = request
  const startedTs = clock.now()
  const did: UnderlyingValuesDid = {
    state: "up_to_date",
    requests: 0,
    charts: 0,
    days: 0,
    problem: null,
  }
  const done = (left: string | null = null) =>
    reportOf("underlying-values", request, startedTs, {
      did,
      left,
      failed: did.charts === 0 ? did.problem : null,
    })
  if (store.kind === "memory") {
    did.state = "no_file_storage"
    return done("The prices need file storage. Nothing was read.")
  }

  /** What was kept, with the days that began since. */
  const load = async (): Promise<UnderlyingsKept> => {
    const state = await readUnderlyingsKept(store)
    for (const row of rows) beginDays(state, row, dayStartOf(startedTs))
    return state
  }
  const endTs = request.deadline - END_MARGIN_MS
  const until = endTs + LEASE_MARGIN_MS
  const { signal, cancel } = abortAt(clock, endTs, request.signal)
  const hasTimeFor = (ms: number): boolean =>
    !signal.aborted && endTs - clock.now() >= ms
  /** The lease, as soon as nobody has it or waits for it. Null when there is no time for a turn after that. */
  const leaseNobodyWants = async (): Promise<Lease | null> => {
    while (hasTimeFor(BACK_TURN_MS)) {
      const lease = await takeLease(store, KALSHI_LEASE, clock.now(), until)
      if (lease) return lease
      await sleep(clock, LOOK_AGAIN_MS)
    }
    return null
  }

  try {
    const reading = new Reading(request, await load(), did, signal)
    if (reading.state.pausedUntil > startedTs) {
      did.state = "paused"
      return done("Kalshi asked for fewer requests. A later run carries on.")
    }
    const next = (part: Part): Next | null =>
      nextOf(reading.state, rows, clock.now(), part)
    /** Reads for as long as the turn lasts, and gives the lease back. */
    const takeTurn = async (
      lease: Lease,
      part: Part,
      ms: number
    ): Promise<void> => {
      try {
        // Whoever had the lease until now may have been another run of this job.
        reading.begin(await load(), ms)
        try {
          for (let day = next(part); day && !reading.isOver(); day = next(part))
            await reading.goThrough(day)
        } finally {
          await saveUnderlyingsKept(store, reading.state)
        }
      } finally {
        await lease.release().catch(() => undefined)
      }
    }

    let pause = 0
    if (next("new")) {
      const lease = await waitForLease({
        store,
        job: KALSHI_LEASE,
        clock,
        until,
        // A run whose turn does not come leaves its place to the next one.
        name: "underlying-values",
        signal,
      })
      if (!lease) {
        did.state = "busy"
        return done(
          "Another job is reading Kalshi's past right now. The next run tries again."
        )
      }
      await takeTurn(lease, "new", TURN_MS)
      pause = BACK_PAUSE_MS
    }
    while (
      !reading.isRunOver() &&
      !next("new") &&
      next("old") &&
      hasTimeFor(pause + BACK_TURN_MS)
    ) {
      await sleep(clock, pause)
      const lease = await leaseNobodyWants()
      if (!lease) break
      await takeTurn(lease, "old", BACK_TURN_MS)
      pause = BACK_PAUSE_MS
    }
    if (next("new") ?? next("old")) did.state = "behind"
  } catch (error) {
    did.state = "behind"
    did.problem ??= sentenceOf(error)
  } finally {
    cancel()
  }
  return done(
    did.state === "behind"
      ? "There are days left to read. The next run carries on."
      : null
  )
}

/** Opens every day of an underlying that began since the last run, and today for a new one. */
function beginDays(
  state: UnderlyingsKept,
  row: UnderlyingChart,
  today: number
): void {
  const wayBack = (): WayBack => ({
    from: dayNameOf(today),
    missed: [],
    isOver: false,
  })
  const own = (state.kept[row.id] ??= {
    to: dayNameOf(today),
    open: { [dayNameOf(today)]: 0 },
    again: {},
    failed: {},
    empty: [],
    seconds: wayBack(),
    minutes: wayBack(),
    firstTs: null,
    newestTs: null,
  })
  while (Date.parse(own.to) < today) {
    own.to = dayNameOf(Date.parse(own.to) + DAY)
    own.open[own.to] = 0
  }
  // A series that the row gets later then goes back from the day on which it came.
  for (const draws of DRAWS)
    if (!drawsOf(row).includes(draws)) own[draws] = wayBack()
}

/** One day of one underlying. */
interface Next {
  row: UnderlyingChart
  own: KeptUnderlying
  /** Its first midnight. */
  day: number
}

/**
 * The newest day of all that can be asked for now. In the way back, when there is none, the
 * next one that nobody went through yet. Null when nothing of that part is left.
 */
function nextOf(
  { kept }: UnderlyingsKept,
  rows: readonly UnderlyingChart[],
  now: number,
  part: Part
): Next | null {
  const yesterday = dayStartOf(now) - DAY
  const due: Next[] = []
  const older: Next[] = []
  for (const row of rows) {
    const own = kept[row.id]
    if (!own) continue
    // Its hours were corrected: today is gone through once more, and `reopenDays` before it.
    if (part === "new" && own.hours !== hoursNameOf(row))
      due.push({ row, own, day: Date.parse(own.to) })
    for (const [name, ts] of Object.entries(own.open)) {
      const day = Date.parse(name)
      if (ts <= now && day >= yesterday === (part === "new"))
        due.push({ row, own, day })
    }
    if (part === "old")
      for (const draws of drawsOf(row))
        if (!own[draws].isOver)
          older.push({ row, own, day: Date.parse(own[draws].from) - DAY })
  }
  // The first of equals: the order of the rows decides.
  const newest = (days: readonly Next[]): Next | null =>
    days.toSorted((a, b) => b.day - a.day)[0] ?? null
  return newest(due) ?? newest(older)
}

/** What a run reads, one turn after the other. It changes `state` and `did` as it goes. */
class Reading {
  private turnEnds = 0
  private failures = 0
  /** The documents that the day in work needs, by the day's first midnight. Null: it is damaged. */
  private readonly days = new Map<number, UnderlyingDay | null>()
  /** The charts that came for them, in the order in which they came. Empty for a day that changed without one. */
  private readonly added = new Map<number, DrawnChart[]>()

  constructor(
    private readonly request: UnderlyingValuesRequest,
    public state: UnderlyingsKept,
    private readonly did: UnderlyingValuesDid,
    private readonly signal: AbortSignal
  ) {}

  /** A turn begins, with what other runs have saved since the last one. */
  begin(state: UnderlyingsKept, turnMs: number): void {
    this.state = state
    this.turnEnds = this.request.clock.now() + turnMs
  }

  isOver(): boolean {
    return this.isRunOver() || this.request.clock.now() >= this.turnEnds
  }

  /** Whether another turn would not get any further either. */
  isRunOver(): boolean {
    const { clock, mostRequests = MOST_REQUESTS } = this.request
    return (
      this.signal.aborted ||
      this.did.requests >= mostRequests ||
      this.failures >= MOST_FAILURES ||
      this.state.pausedUntil > clock.now()
    )
  }

  /** Asks for every chart of a day that is due, saves what came, and writes down when to look at the day again. */
  async goThrough({ row, own, day }: Next): Promise<void> {
    // Before any document is corrected, or nothing would show that its day has to be read again.
    if (own.hours !== hoursNameOf(row) && !(await this.reopenDays(row, own)))
      return
    const name = dayNameOf(day)
    for (const draws of drawsOf(row)) {
      const back = own[draws]
      // One that is further back is open for the other charts, or for a second question.
      if (!back.isOver && day === Date.parse(back.from) - DAY) back.from = name
    }
    // Stands when the run breaks off in here: the next one then goes on with this day.
    own.open[name] = 0
    this.days.clear()
    this.added.clear()
    let dueTs: number
    try {
      dueTs = await this.readDay(row, own, day)
    } finally {
      await this.save(own)
    }
    if (dueTs === Infinity) delete own.open[name]
    else own.open[name] = dueTs
    const saved = this.days.get(day)
    const isEmpty =
      dueTs === Infinity &&
      saved &&
      knownIn(saved) === null &&
      chartEventsOf(row, day).length > 0
    const others = own.empty.filter((other) => other !== name)
    own.empty = isEmpty ? [...others, name].sort() : others
  }

  /**
   * Opens every saved day again that has other hours than its row, because the row was
   * corrected. Otherwise a trading day that was once taken for a holiday stays empty.
   * False when the run ended meanwhile.
   */
  private async reopenDays(
    row: UnderlyingChart,
    own: KeptUnderlying
  ): Promise<boolean> {
    const { store } = this.request
    const starts: number[] = []
    for (
      let start = Date.parse(own.to);
      start >= Date.parse(firstDayOf(row, own));
      start -= DAY
    )
      starts.push(start)
    const reopened: string[] = []
    for (let i = 0; i < starts.length; i += DAYS_AT_ONCE) {
      if (this.signal.aborted) return false
      await Promise.all(
        starts.slice(i, i + DAYS_AT_ONCE).map(async (start) => {
          const saved = await readUnderlyingDay(store, row.id, start).catch(
            (error: unknown) => {
              // Left alone, as in `documentOf`.
              if (error instanceof DamagedDayError) return null
              throw error
            }
          )
          if (saved && !hasHoursOf(row, start, saved))
            reopened.push(dayNameOf(start))
        })
      )
    }
    for (const name of reopened) own.open[name] = 0
    own.hours = hoursNameOf(row)
    // A run that is killed after it corrected a document must not lose that its day is open.
    if (reopened.length > 0) await saveUnderlyingsKept(store, this.state)
    return true
  }

  /** From when on the day has something to ask for. Infinity when it is finished. */
  private async readDay(
    row: UnderlyingChart,
    own: KeptUnderlying,
    day: number
  ): Promise<number> {
    const { clock } = this.request
    const name = dayNameOf(day)
    const saved = await this.documentOf(row, own, day)
    if (!saved) return clock.now() + MISSING_AGAIN_MS
    const all = chartEventsOf(row, day)
    // A day without trading has no chart. It is saved for what it says: closed.
    if (all.length === 0) this.added.set(day, [])
    const found = { seconds: 0, minutes: 0 }
    const missing = { seconds: 0, minutes: 0 }
    const waiting = { seconds: 0, minutes: 0 }
    let nextTs = Infinity
    let failures = 0
    for (const event of all) {
      const { ticker, draws, readyTs, goneTs } = event
      // Kalshi has none from then, or the way back comes there later.
      if (name < own[draws].from) continue
      const isSaved = saved.events.includes(ticker)
      // With one chart it is a day with charts, whatever is counted besides.
      if (isSaved) found[draws]++
      // It was whole, or it was asked for a second time.
      if (isSaved && own.again[ticker] === undefined) continue
      if (saved.without.includes(ticker)) missing[draws]++
      else if (goneTs <= clock.now()) {
        delete own.again[ticker]
        delete own.failed[ticker]
        missing[draws]++
      } else {
        let dueTs = own.failed[ticker] ?? own.again[ticker] ?? readyTs
        if (dueTs > clock.now()) {
          const isMissing = own.again[ticker] !== undefined
          if (isMissing && own.failed[ticker] === undefined) missing[draws]++
          else waiting[draws]++
        } else {
          if (this.isOver()) return 0
          const outcome = await this.readChart(row, own, event, isSaved)
          if (outcome === "failed") {
            if (this.signal.aborted) return 0
            if (this.state.pausedUntil > clock.now())
              return this.state.pausedUntil
            if (++failures >= MOST_DAY_FAILURES)
              return clock.now() + FAILED_AGAIN_MS
            waiting[draws]++
          } else {
            failures = 0
            if (outcome === "found") found[draws]++
            else missing[draws]++
          }
          dueTs = own.failed[ticker] ?? own.again[ticker] ?? Infinity
        }
        nextTs = Math.min(nextTs, dueTs)
      }
    }

    for (const draws of drawsOf(row)) {
      if (found[draws] === 0 && (missing[draws] === 0 || waiting[draws] > 0))
        continue
      const isWeekly = draws === "minutes" && row.minutes.isWeekly
      const most = LAST_MISSED_DAYS * (isWeekly ? LAST_MISSED_WEEKS : 1)
      weighDay(own[draws], name, found[draws] > 0, most)
    }
    return nextTs
  }

  /**
   * Asks for one chart and puts it into every day that it covers.
   *
   * @param isSaved It came before and broke off, so this is the second question.
   */
  private async readChart(
    row: UnderlyingChart,
    own: KeptUnderlying,
    event: ChartEvent,
    isSaved: boolean
  ): Promise<"found" | "missing" | "failed"> {
    const { rest, clock } = this.request
    const { ticker, fromTs, closeTs, goneTs } = event
    const askedTs = clock.now()
    this.did.requests++
    let chart: ChartValues | null = null
    let isUnreadable = false
    try {
      const body = await rest.read(EVENT_CHART, {
        params: { event_ticker: ticker },
        signal: this.signal,
      })
      chart = readUnderlyingChart(body)
      if (chart && chart.id !== row.id)
        throw new WireError(`Kalshi drew ${chart.id} instead of ${row.id}`)
    } catch (error) {
      const status = error instanceof KalshiError ? error.status : null
      if (status !== 404 && !this.signal.aborted)
        this.did.problem ??= `${ticker}: ${sentenceOf(error)}`
      isUnreadable = error instanceof WireError
      if (status !== 404 && !isUnreadable) {
        this.failures++
        if (status === 429) this.state.pausedUntil = clock.now() + PAUSE_MS
        else if (!this.signal.aborted) {
          // What is soon gone cannot wait for a day.
          const isSoon = own.failed[ticker] === undefined || goneTs !== Infinity
          own.failed[ticker] =
            askedTs + (isSoon ? FAILED_AGAIN_MS : STILL_FAILED_AGAIN_MS)
        }
        return "failed"
      }
    }
    this.failures = 0
    delete own.failed[ticker]

    const { closingMs = 0, tradingHours } = row
    const everyMs = chart?.everyMs ?? 0
    const open = tradingStretches(tradingHours, fromTs - DAY, closeTs + DAY)
    // The last value of a chart that still grows is not that of a whole second or minute.
    const points = (chart?.points ?? []).filter(
      ({ ts }) =>
        ts + everyMs <= askedTs &&
        open.some(([start, end]) => ts >= start && ts < end + closingMs)
    )
    // Of a ticker that it does not know Kalshi draws another time of that day.
    const isFound = points.some(({ ts }) => ts >= fromTs && ts < closeTs)
    // One that this code cannot read is asked for every day, until the code can. One that
    // is soon gone is asked for in every run until then: what it shows is there only now.
    const isKept = goneTs === Infinity
    const isSecondTime = own.again[ticker] !== undefined
    delete own.again[ticker]
    if (!isFound && (isUnreadable || !isSecondTime || !isKept)) {
      own.again[ticker] =
        askedTs + (isKept ? MISSING_AGAIN_MS : FAILED_AGAIN_MS)
      return "missing"
    }
    // What came the first time stays.
    if (!isFound && isSaved) return "missing"
    if (isFound) this.did.charts++
    // The next chart has none of the time that this one lacks.
    if (
      isFound &&
      isKept &&
      !isSaved &&
      breaksOff(points, open, event, everyMs)
    )
      own.again[ticker] = askedTs + MISSING_AGAIN_MS
    for (let start = dayStartOf(fromTs); start < closeTs; start += DAY) {
      if (!chartEventsOf(row, start).some((other) => other.ticker === ticker))
        continue
      const day = await this.documentOf(row, own, start)
      if (!day) continue
      const list = isFound ? "events" : "without"
      const noted = [...new Set([...day[list], ticker])].sort()
      this.days.set(start, { ...day, [list]: noted })
      const charts = this.added.get(start) ?? []
      if (isFound && chart)
        charts.push({
          event: ticker,
          everyMs,
          points: points.filter(({ ts }) => dayStartOf(ts) === start),
        })
      this.added.set(start, charts)
    }
    return isFound ? "found" : "missing"
  }

  /** What is saved of a day, or a new document. Null when it is damaged: it is then left alone, for somebody to look at. */
  private async documentOf(
    row: UnderlyingChart,
    own: KeptUnderlying,
    start: number
  ): Promise<UnderlyingDay | null> {
    const known = this.days.get(start)
    if (known !== undefined) return known
    let day: UnderlyingDay | null = null
    try {
      day = await readUnderlyingDay(this.request.store, row.id, start)
      if (!day) day = emptyUnderlyingDay(row, start)
      else if (!hasHoursOf(row, start, day)) {
        day = corrected(row, own, start, day)
        this.added.set(start, this.added.get(start) ?? [])
      }
    } catch (error) {
      if (!(error instanceof DamagedDayError)) throw error
      this.did.problem ??= error.message
    }
    this.days.set(start, day)
    return day
  }

  /** Writes the days that changed. When the oldest and the newest value were known comes from all that were read, so it is right again after the state was lost. */
  private async save(own: KeptUnderlying): Promise<void> {
    for (const [start, before] of this.days) {
      if (!before) continue
      const charts = this.added.get(start)
      const day = charts ? withUnderlyingValues(before, charts) : before
      if (charts) {
        await saveUnderlyingDay(this.request.store, day)
        this.days.set(start, day)
        this.did.days++
      }
      const known = knownIn(day)
      if (!known) continue
      own.firstTs = Math.min(own.firstTs ?? Infinity, known[0])
      own.newestTs = Math.max(own.newestTs ?? 0, known[1])
    }
  }
}

/** Whether a saved day says what its row says about when the market was closed. */
const hasHoursOf = (
  row: UnderlyingChart,
  start: number,
  { closed }: UnderlyingDay
): boolean =>
  JSON.stringify(closed) ===
  JSON.stringify(emptyUnderlyingDay(row, start).closed)

/**
 * A saved day with the hours that its row has now. A chart that covers time which was taken
 * for closed is asked for again, also one that is saved: that time was left out of it.
 */
function corrected(
  row: UnderlyingChart,
  own: KeptUnderlying,
  start: number,
  saved: UnderlyingDay
): UnderlyingDay {
  const again = new Set<string>()
  for (const { ticker, draws, fromTs, closeTs } of chartEventsOf(row, start)) {
    const isOpened = saved.closed.some(([from, to]) => {
      const [begins, ends] = [Math.max(from, fromTs), Math.min(to, closeTs)]
      return (
        begins < ends &&
        tradingStretches(row.tradingHours, begins, ends).length > 0
      )
    })
    if (!isOpened) continue
    again.add(ticker)
    // The way back comes to an older one by itself.
    if (saved.events.includes(ticker) && saved.day >= own[draws].from)
      own.again[ticker] = 0
  }
  return {
    ...saved,
    closed: emptyUnderlyingDay(row, start).closed,
    without: saved.without.filter((ticker) => !again.has(ticker)),
  }
}

/** Whether a chart lacks the last second or minute of its time in which the market was open. A whole one has it. */
function breaksOff(
  points: ChartValues["points"],
  open: ReturnType<typeof tradingStretches>,
  { fromTs, closeTs }: ChartEvent,
  everyMs: number
): boolean {
  const end = Math.max(
    ...open
      .filter(([start, stop]) => start < closeTs && stop > fromTs)
      .map(([, stop]) => Math.min(stop, closeTs))
  )
  return !points.some(({ ts }) => ts < end && ts >= end - everyMs)
}

/**
 * Notes for the way back with one kind of chart whether a day that was gone through had
 * one. `most` trading days in a row without a chart are its end. Such a day counts from the
 * first time on, so that the job does not go through months of nothing meanwhile. When its
 * chart is there a day later, Kalshi had only failed to say so: what is older is asked for
 * after all.
 */
function weighDay(
  back: WayBack,
  name: string,
  hasChart: boolean,
  most: number
): void {
  if (hasChart) {
    const older = back.missed.filter((day) => day < name)
    if (older.length < back.missed.length) back.isOver = false
    back.missed = older
  } else if (name === back.from && !back.isOver) {
    back.missed = [...new Set([...back.missed, name])]
    back.isOver = back.missed.length >= most
  }
}
