/**
 * Whether the profit that a bot booked agrees with the results that Kalshi published.
 *
 * A bot forgets a result an hour after the close and keeps only what the result made: the
 * profit curve of the run. So a result that it had wrong, or never got, is found there and
 * nowhere else, and it is found for every kind of contract, also one whose results ktrader's
 * own journal does not follow. The run's fills are played again with Kalshi's results and
 * the two profits are compared at one calm moment for each day.
 *
 * The gap between the two is followed from day to day, not taken anew: one wrong result
 * makes every later total wrong, and it belongs to one day. A gap that closes again later
 * was only a result that came late.
 */
import type { Fill, Position } from "../orders"
import { applyFill, flatPosition, settlePosition } from "../risk/account"
import type { Micros, Qty } from "../units"
import { BOOKS_CENT } from "./books-check"
import type { DayRange, PublishedResult } from "./books-check"

const MINUTE = 60_000
/** No moment has to be calmer than this. */
const CALM_MS = 10 * MINUTE
/** One that is less calm than this says nothing: the bot asks for a result every 30 seconds, and its database may be slow. */
const LEAST_CALM_MS = 3 * MINUTE
/** The exchange's clock and the bot's may put a fill on two sides of a moment. */
const FILL_MS = MINUTE

/** One run as the bot wrote it down. */
export interface RunBooks {
  runId: string
  startedTs: number
  /** Null while it is on. */
  endedTs: number | null
  /** Its profit after fees, oldest first: one point a minute while it is on, and one whenever something was booked. */
  curve: readonly { ts: number; pnl: Micros }[]
  /** Every fill on the markets that had not closed when the curve begins, also those from before it. */
  fills: readonly Pick<
    Fill,
    "ticker" | "ts" | "book" | "price" | "qty" | "fee"
  >[]
}

/** What Kalshi says about the markets of the runs, by ticker. */
export interface ProfitSources {
  /** The result in it is null while a market has none. One that nobody could ask about is not in the map. */
  results: ReadonlyMap<string, Omit<PublishedResult, "ticker">>
  /** When a market closes, as far as that is known without asking. */
  closes: ReadonlyMap<string, number>
  /** How long after its end a day is looked at. */
  afterMs: number
}

export interface ProfitCheck {
  day: string
  runId: string
  /** What the run made on the day by the bot, and by Kalshi's results. Null when they agree. */
  gap: {
    /** The market it is about, when only one can be. */
    ticker: string | null
    booked: Micros
    kalshi: Micros
  } | null
  /** Markets whose result is needed and that nobody could ask about. The day is not compared then. */
  unknown: string[]
}

const netOf = ({ realized, fees }: Position): Micros => realized - fees

/** A moment, what the bot had booked by then, and how that differs from Kalshi's results. */
interface Mark {
  ts: number
  pnl: Micros
  off: Micros
}

const isNear = (a: Micros, b: Micros): boolean => Math.abs(a - b) < BOOKS_CENT

/** Compares a run on these days: one after the other without a gap, the oldest first. */
export function compareProfit(
  days: readonly DayRange[],
  run: RunBooks,
  { results, closes, afterMs }: ProfitSources
): ProfitCheck[] {
  const [first] = days
  if (!first) return []
  const markets = marketsOf(run, results)
  const lookAt = (ts: number, pnl: Micros): Mark => {
    let made = 0
    for (const { fills, published } of markets) {
      let position = flatPosition("")
      for (const fill of fills)
        if (fill.ts <= ts) position = applyFill(position, fill)
      if (published && published.result !== null && published.closeTs <= ts)
        position = settlePosition(position, published.result)
      made += netOf(position)
    }
    return { ts, pnl, off: pnl - made }
  }
  const moments = calmMoments(run, markets)
  const markBy = (limit: number, after: number): Mark | null => {
    const best = calmest(moments(limit), after)
    return best && lookAt(best.ts, best.pnl)
  }

  let last: Mark | null =
    run.startedTs >= first.from
      ? { ts: run.startedTs, pnl: 0, off: 0 }
      : // Where the look at the day before ended.
        markBy(first.from + afterMs, -Infinity)
  const marks = days.map(({ day, to }) => {
    const from = last
    last = markBy(to + afterMs, from?.ts ?? -Infinity) ?? from
    return { day, from, to: last }
  })

  /** The gap as it was when both sides last agreed, or after the last difference that was named. */
  let agreed: Micros | null = null
  return marks.flatMap(({ day, from, to }, index): ProfitCheck[] => {
    // Nothing was written down since. The next day that has a moment is about this one as well.
    if (!from || !to || to.ts === from.ts) return []
    agreed ??= from.off
    const base = agreed
    const about = { day, runId: run.runId }
    const unknown = markets.flatMap((one) =>
      one.held !== 0 && !one.published && (closes.get(one.ticker) ?? 0) <= to.ts
        ? [one.ticker]
        : []
    )
    if (unknown.length > 0) return [{ ...about, gap: null, unknown }]
    const isLate = marks
      .slice(index + 1)
      .some((later) => later.to !== null && isNear(later.to.off, base))
    if (isNear(to.off, base) || isLate)
      return [{ ...about, gap: null, unknown }]
    agreed = to.off
    const booked = to.pnl - from.pnl
    const gap = {
      ticker: marketOf(
        [
          from,
          ...moments(to.ts).filter(
            ({ ts, calm }) => ts > from.ts && calm >= LEAST_CALM_MS
          ),
        ],
        markets,
        ({ ts, pnl }) => isNear(lookAt(ts, pnl).off, base)
      ),
      booked,
      kalshi: booked - (to.off - base),
    }
    return [{ ...about, gap, unknown }]
  })
}

/** What the fills leave. */
const leftOf = (fills: RunBooks["fills"]): Qty =>
  fills.reduce((sum, { book, qty }) => sum + (book === "bid" ? qty : -qty), 0)

/** The markets of which a run held something to the end: those whose results it needs. */
export function heldMarkets({ fills }: Pick<RunBooks, "fills">): string[] {
  const left = new Map<string, Qty>()
  for (const fill of fills)
    left.set(fill.ticker, (left.get(fill.ticker) ?? 0) + leftOf([fill]))
  return [...left].flatMap(([ticker, qty]) => (qty === 0 ? [] : [ticker]))
}

interface Traded {
  ticker: string
  fills: RunBooks["fills"]
  published: Omit<PublishedResult, "ticker"> | null
  /** Contracts that the run held to the end. Without any the result means nothing to it. */
  held: Qty
}

function marketsOf(
  { fills }: RunBooks,
  results: ProfitSources["results"]
): Traded[] {
  const byTicker = new Map<string, RunBooks["fills"][number][]>()
  for (const fill of [...fills].sort((a, b) => a.ts - b.ts)) {
    const known = byTicker.get(fill.ticker)
    if (known) known.push(fill)
    else byTicker.set(fill.ticker, [fill])
  }
  return [...byTicker].map(([ticker, own]) => ({
    ticker,
    fills: own,
    published: results.get(ticker) ?? null,
    held: leftOf(own),
  }))
}

interface Moment {
  ts: number
  pnl: Micros
  /** How long ago the last result was out, at most `CALM_MS`. */
  calm: number
}

/**
 * The moments up to a limit, with how much the profit says at each: nothing while a market
 * has closed and is not settled, because the bot may have its result or not, and nothing
 * around a fill, which may be on its way into the books.
 */
function calmMoments(
  { curve, endedTs }: RunBooks,
  markets: readonly Traded[]
): (limit: number) => Moment[] {
  /** From the close until the result is out. */
  const unsure = markets
    .flatMap(({ held, published }) =>
      held === 0 || !published || published.result === null
        ? []
        : [
            {
              from: published.closeTs,
              to: Math.max(published.closeTs, published.settledTs ?? 0),
            },
          ]
    )
    .sort((a, b) => a.from - b.from)
  const fills = markets
    .flatMap((one) => one.fills.map(({ ts }) => ts))
    .sort((a, b) => a - b)
  /** For moments that come one after the other. */
  const watch = () => {
    let [closed, filled] = [0, 0]
    let lastOut = -Infinity
    return (ts: number): number => {
      for (; (unsure[closed]?.from ?? Infinity) <= ts; closed++)
        lastOut = Math.max(lastOut, unsure[closed]?.to ?? lastOut)
      for (; (fills[filled] ?? Infinity) <= ts - FILL_MS; filled++);
      return (fills[filled] ?? Infinity) < ts + FILL_MS
        ? 0
        : Math.max(0, Math.min(CALM_MS, ts - lastOut))
    }
  }
  const calmAt = watch()
  const known = [...curve]
    .sort((a, b) => a.ts - b.ts)
    .map((point) => ({ ...point, calm: calmAt(point.ts) }))
  return (limit) => {
    const before = known.filter(({ ts }) => ts <= limit)
    const newest = before.at(-1)
    // A run that has ended writes nothing more until something is booked, so its last word holds.
    return newest && endedTs !== null && endedTs <= limit
      ? [...before, { ts: limit, pnl: newest.pnl, calm: watch()(limit) }]
      : before
  }
}

/** The calmest moment after `after`, and the newest among several. Null when none is calm enough. */
function calmest(moments: readonly Moment[], after: number): Moment | null {
  let best: Moment | null = null
  for (const one of moments)
    if (
      one.ts > after &&
      one.calm >= LEAST_CALM_MS &&
      one.calm >= (best?.calm ?? 0)
    )
      best = one
  return best
}

/** The one market that ended between the last of these moments at which both sides agreed and the next one. Null when several did. */
function marketOf(
  moments: readonly Pick<Moment, "ts" | "pnl">[],
  markets: readonly Traded[],
  agrees: (moment: Pick<Moment, "ts" | "pnl">) => boolean
): string | null {
  const at = moments.findLastIndex(agrees)
  const [last, next] = [moments[at], moments[at + 1]]
  if (!last || !next) return null
  const [market, ...others] = markets.filter(
    ({ held, published }) =>
      held !== 0 &&
      published !== null &&
      published.closeTs > last.ts &&
      published.closeTs <= next.ts
  )
  return market && others.length === 0 ? market.ticker : null
}
