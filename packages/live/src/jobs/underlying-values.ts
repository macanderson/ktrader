/**
 * Saves the prices that Kalshi settles its currency, index, yield, metal and oil
 * contracts on, from the charts that it draws of its events. What is kept and how it is
 * read: `../underlying-values.ts`. Which events: `@ktrader/kalshi/underlying-events`.
 *
 * Kalshi does not say for how long it keeps a chart. So every run first reads what is new
 * for each underlying, the newest day first, and then goes back day by day until Kalshi
 * has no more. A chart with values is asked for once. One that is missing is asked for a
 * second time a day later and then noted in its day, so that a market that was closed
 * after all is left alone.
 *
 * Its parts: the limits; `runUnderlyingValues`; `beginDays` and `nextOf`, which say what
 * comes next; `Reading`, which goes through a day.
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
import type { UnderlyingDay } from "../underlying-values"
import {
  hasAllOf,
  readUnderlyingsKept,
  saveUnderlyingsKept,
} from "../underlyings-kept"
import type { KeptUnderlying, UnderlyingsKept } from "../underlyings-kept"
import { sentenceOf } from "./learn"
import { KALSHI_LEASE, waitForLease } from "./lease"
import type { Lease } from "./lease"
import { abortAt, reportOf } from "./report"
import type { JobReport, JobTools } from "./report"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Two and a half minutes at the pace of the jobs (`BULK_PACE`). An hour of trading brings about 25 new charts: the rest goes back in time. */
const MOST_REQUESTS = 300
/** Nobody else reads Kalshi's past meanwhile, and a job that waits for its turn gives up after five minutes. */
const TURN_MS = 240 * SECOND
/** How long after its close a chart is asked for. An index is worked out for a few minutes more. */
const WHOLE_AFTER_MS = 6 * MINUTE
/** When to ask a second time for a chart that was missing, and for one that Kalshi could not answer for. */
const MISSING_AGAIN_MS = DAY
const FAILED_AGAIN_MS = 20 * MINUTE
/** A chart that is missing so long after its close is not asked for a second time. */
const SETTLED_MS = 7 * DAY
/** After so many trading days in a row without a chart there are no older ones. */
const LAST_MISSED_DAYS = 5
/** After so many failures in a row, each of another underlying or day, it is Kalshi. */
const MOST_FAILURES = 3
/** How long to leave Kalshi alone after it asked for fewer requests, on top of the patience of `bulkRest`. */
const PAUSE_MS = 10 * MINUTE
const END_MARGIN_MS = 15 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND

const EVENT_CHART = "/live_data/events/{event_ticker}"
const DRAWS = ["seconds", "minutes"] as const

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
    for (const { id } of rows) beginDays(state, id, dayStartOf(startedTs))
    return state
  }
  const endTs = request.deadline - END_MARGIN_MS
  const { signal, cancel } = abortAt(clock, endTs, request.signal)
  let lease: Lease | null = null
  try {
    const known = await load()
    if (known.pausedUntil > startedTs) {
      did.state = "paused"
      return done("Kalshi asked for fewer requests. A later run carries on.")
    }
    if (!nextOf(known, rows, startedTs)) return done()
    lease = await waitForLease({
      store,
      job: KALSHI_LEASE,
      clock,
      until: endTs + LEASE_MARGIN_MS,
      signal,
    })
    if (!lease) {
      did.state = "busy"
      return done(
        "Another job is reading Kalshi's past right now. The next run tries again."
      )
    }
    // Whoever had the lease until now may have been another run of this job.
    const state = await load()
    const reading = new Reading(request, state, did, signal)
    try {
      let next = nextOf(state, rows, clock.now())
      while (next && !reading.isOver()) {
        await reading.goThrough(next)
        next = nextOf(state, rows, clock.now())
      }
      if (next) did.state = "behind"
    } finally {
      await saveUnderlyingsKept(store, state)
    }
  } catch (error) {
    did.state = "behind"
    did.problem ??= sentenceOf(error)
  } finally {
    cancel()
    await lease?.release().catch(() => undefined)
  }
  return done(
    did.state === "behind"
      ? "There are days left to read. The next run carries on."
      : null
  )
}

/** Opens every day of an underlying that began since the last run, and today for a new one. */
function beginDays(state: UnderlyingsKept, id: string, today: number): void {
  const own = (state.kept[id] ??= {
    from: dayNameOf(today),
    to: dayNameOf(today),
    open: { [dayNameOf(today)]: 0 },
    again: {},
    empty: [],
    missed: { seconds: [], minutes: [] },
    ends: { seconds: null, minutes: null },
    firstTs: null,
    newestTs: null,
  })
  while (Date.parse(own.to) < today) {
    own.to = dayNameOf(Date.parse(own.to) + DAY)
    own.open[own.to] = 0
  }
}

/** One day of one underlying. */
interface Next {
  row: UnderlyingChart
  own: KeptUnderlying
  /** Its first midnight. */
  day: number
}

/** The newest day of all that can be asked for now. When there is none, the next one back in time. Null when there is nothing left. */
function nextOf(
  { kept }: UnderlyingsKept,
  rows: readonly UnderlyingChart[],
  now: number
): Next | null {
  const due: Next[] = []
  const older: Next[] = []
  for (const row of rows) {
    const own = kept[row.id]
    if (!own) continue
    for (const [day, ts] of Object.entries(own.open))
      if (ts <= now) due.push({ row, own, day: Date.parse(day) })
    if (!hasAllOf(row, own))
      older.push({ row, own, day: Date.parse(own.from) - DAY })
  }
  // The first of equals: the order of the rows decides.
  const newest = (days: readonly Next[]): Next | null =>
    days.toSorted((a, b) => b.day - a.day)[0] ?? null
  return newest(due) ?? newest(older)
}

/** A run that has the lease. It changes `state` and `did` as it goes. */
class Reading {
  private readonly turnEnds: number
  private failures = 0
  /** The documents that the day in work needs, by the day's first midnight. Null: it is damaged. */
  private readonly days = new Map<number, UnderlyingDay | null>()
  /** The charts that came for them, in the order in which they came. Empty for a day that changed without one. */
  private readonly added = new Map<number, ChartValues[]>()

  constructor(
    private readonly request: UnderlyingValuesRequest,
    private readonly state: UnderlyingsKept,
    private readonly did: UnderlyingValuesDid,
    private readonly signal: AbortSignal
  ) {
    this.turnEnds = request.clock.now() + TURN_MS
  }

  isOver(): boolean {
    const { clock, mostRequests = MOST_REQUESTS } = this.request
    return (
      this.signal.aborted ||
      clock.now() >= this.turnEnds ||
      this.did.requests >= mostRequests ||
      this.failures >= MOST_FAILURES ||
      this.state.pausedUntil > clock.now()
    )
  }

  /** Asks for every chart of a day that is due, saves what came, and writes down when to look at the day again. */
  async goThrough({ row, own, day }: Next): Promise<void> {
    const name = dayNameOf(day)
    if (day < Date.parse(own.from)) own.from = name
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
  }

  /** From when on the day has something to ask for. Infinity when it is finished. */
  private async readDay(
    row: UnderlyingChart,
    own: KeptUnderlying,
    day: number
  ): Promise<number> {
    const { clock } = this.request
    const name = dayNameOf(day)
    const saved = await this.documentOf(row, day)
    if (!saved) return clock.now() + MISSING_AGAIN_MS
    const all = chartEventsOf(row, day)
    // A day without trading has no chart. It is saved for what it says: closed.
    if (all.length === 0) this.added.set(day, [])
    const found = { seconds: 0, minutes: 0 }
    const missing = { seconds: 0, minutes: 0 }
    const waiting = { seconds: 0, minutes: 0 }
    let nextTs = Infinity
    for (const event of all) {
      const { ticker, draws, closeTs } = event
      if (name < (own.ends[draws] ?? "")) continue
      if (saved.events.includes(ticker)) found[draws]++
      else if (saved.without.includes(ticker)) missing[draws]++
      else {
        let dueTs = own.again[ticker] ?? closeTs + WHOLE_AFTER_MS
        if (dueTs > clock.now()) {
          if (own.again[ticker] === undefined) waiting[draws]++
          else missing[draws]++
        } else {
          if (this.isOver()) return 0
          const outcome = await this.readChart(row, own, event)
          if (outcome === "failed")
            return this.signal.aborted ? 0 : clock.now() + FAILED_AGAIN_MS
          if (outcome === "found") found[draws]++
          else missing[draws]++
          dueTs = own.again[ticker] ?? Infinity
        }
        nextTs = Math.min(nextTs, dueTs)
      }
    }

    const isEmpty =
      all.length > 0 &&
      found.seconds + found.minutes === 0 &&
      nextTs === Infinity
    const others = own.empty.filter((other) => other !== name)
    own.empty = isEmpty ? [...others, name].sort() : others
    if (name === own.from)
      for (const draws of DRAWS) {
        if (found[draws] > 0) own.missed[draws] = []
        else if (missing[draws] > 0 && waiting[draws] === 0) {
          const missed = new Set([...own.missed[draws], name])
          own.missed[draws] = [...missed]
          if (missed.size >= LAST_MISSED_DAYS) own.ends[draws] ??= name
        }
      }
    return nextTs
  }

  /** Asks for one chart and puts it into every day that it covers. */
  private async readChart(
    row: UnderlyingChart,
    own: KeptUnderlying,
    event: ChartEvent
  ): Promise<"found" | "missing" | "failed"> {
    const { rest, clock } = this.request
    const { ticker, draws, fromTs, closeTs } = event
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
      if (status === 429) this.state.pausedUntil = clock.now() + PAUSE_MS
      if (status !== 404 && !this.signal.aborted)
        this.did.problem ??= `${ticker}: ${sentenceOf(error)}`
      isUnreadable = error instanceof WireError
      if (status !== 404 && !isUnreadable) {
        this.failures++
        return "failed"
      }
    }
    this.failures = 0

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
    // One that this code cannot read is asked for every day, until the code can.
    const isFinal =
      isFound ||
      (!isUnreadable &&
        (own.again[ticker] !== undefined ||
          askedTs > closeTs + SETTLED_MS ||
          (row.isLiveOnly === true && draws === "seconds")))
    delete own.again[ticker]
    if (!isFinal) {
      own.again[ticker] = askedTs + MISSING_AGAIN_MS
      return "missing"
    }
    if (isFound) this.did.charts++
    for (let start = dayStartOf(fromTs); start < closeTs; start += DAY) {
      if (!chartEventsOf(row, start).some((other) => other.ticker === ticker))
        continue
      const day = await this.documentOf(row, start)
      if (!day) continue
      const list = isFound ? "events" : "without"
      const noted = [...new Set([...day[list], ticker])].sort()
      this.days.set(start, { ...day, [list]: noted })
      const charts = this.added.get(start) ?? []
      if (isFound && chart)
        charts.push({
          ...chart,
          points: points.filter(({ ts }) => dayStartOf(ts) === start),
        })
      this.added.set(start, charts)
    }
    return isFound ? "found" : "missing"
  }

  /** What is saved of a day, or a new document. Null when it is damaged: it is then left alone, for somebody to look at. */
  private async documentOf(
    row: UnderlyingChart,
    start: number
  ): Promise<UnderlyingDay | null> {
    const known = this.days.get(start)
    if (known !== undefined) return known
    let day: UnderlyingDay | null = null
    try {
      day =
        (await readUnderlyingDay(this.request.store, row.id, start)) ??
        emptyUnderlyingDay(row, start)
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
        this.did.days++
      }
      const known = knownIn(day)
      if (!known) continue
      own.firstTs = Math.min(own.firstTs ?? Infinity, known[0])
      own.newestTs = Math.max(own.newestTs ?? 0, known[1])
    }
  }
}
