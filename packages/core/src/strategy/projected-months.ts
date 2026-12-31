/**
 * What a run made in each month beside what the tests of its strategies had projected for that
 * month, in dollars. A projection is only as good as this comparison says.
 *
 * Like every projection it is a range and says what it rests on (`KScores` in `account.ts`):
 * from the low end with no edge left to the high end with all the edge of the tests, without the
 * worst and the best 5 of 100. It goes by the days of the tests from before the run began, so
 * no trade of the run is in it, and a test that is made again later changes nothing.
 *
 * - **Size**: what the bot bought in a market of that month on average, not what a test account
 *   would have grown to. So a month tells of the edge and of the number of trades, and not of the stakes.
 * - **Pace**: as many trades a day as in the tests, or as in their last `RECENT_DAYS` days where
 *   that is fewer, as the replays of the K scores do.
 * - **Width**: how the days of the tests differ, how far their average itself can be off, and the
 *   losses that a test of dear contracts has not seen yet (`lossesAhead`). A New York day is one
 *   observation. It is an even range around the average, so it is rough while a month is short.
 *
 * The range covers luck and an edge that fades. It does not cover a market in which a strategy finds more or
 * fewer trades than in the tests, so more than 10 of 100 months can end outside of it: whoever shows it says so.
 */
import { RECENT_DAYS } from "../account"
import { studentInv } from "../math/student"
import { type LedgerTrade, overTs } from "../records/run-ledger"
import { type DayTally, lossesAhead } from "../sim/stats"
import { fromNewYork, newYork, newYorkDay } from "../time"
import type { Micros } from "../units"
import {
  daysBefore,
  marketOf,
  RATIO_DAYS,
  RATIO_TRADES,
  type TestedPart,
} from "./against-test"

const DAY = 86_400_000

/** What a month makes with so much of the edge: 5 of 100 months less than `low`, 5 of 100 more than `high`. */
export interface MonthEnds {
  low: Micros
  middle: Micros
  high: Micros
}

export interface Projection {
  /** The range to lead with: the lowest end of the three below, and the high end of all the edge. */
  low: Micros
  high: Micros
  whole: MonthEnds
  half: MonthEnds
  /** A contract loses its fee on average and no more. */
  none: MonthEnds
  /** Whether a month like this can tell all the edge from none: even a bad month with it beats a good one without. */
  tellsEdge: boolean
}

export interface ProjectedMonth {
  /** In New York, as "2026-12". */
  month: string
  /** The part of the month that the run covers, in days. */
  days: number
  /** The trades that were over in it, and what they made after fees. */
  trades: number
  made: Micros
  /** Null while no trade is over, because nobody knows the size then. */
  projected: Projection | null
  /** `made` against `low` and `high`. */
  verdict: "too_early" | "below" | "within" | "above"
}

export interface ProjectedMonths {
  /** The days of the tests before the run, all strategies together: the first and the last day as "2026-12-01", and the trades. */
  basis: { from: string; through: string; trades: number }
  /** The first month first. */
  months: ProjectedMonth[]
}

/** The profit of one day of a test: its average, how the days differ as a square, and how far the average can be off as a square. */
interface Daily {
  mean: number
  variance: number
  error: number
}

interface PartBefore {
  part: TestedPart
  days: DayTally[]
  /** Contracts in a market of the test. */
  size: number
  /** Markets a day at the pace that counts. */
  markets: number
  edges: Record<"whole" | "half" | "none", Daily>
  /** How many standard errors the 5 of 100 are away, with this many days of a test. */
  errors: number
}

const sumOf = <T>(rows: readonly T[], of: (row: T) => number): number =>
  rows.reduce((sum, row) => sum + of(row), 0)

type Before = ReturnType<typeof daysBefore>

/** Null for a strategy that never traded in its test: nothing is projected for it. */
function partBefore(part: TestedPart, before: Before): PartBefore | null {
  const { days, count, end } = before
  const markets = sumOf(days, (day) => day.markets)
  const qty = sumOf(days, (day) => day.qty)
  if (markets === 0 || qty === 0) return null
  const recent = Math.min(count, RECENT_DAYS)
  const since = new Date(Date.parse(end) - recent * DAY)
    .toISOString()
    .slice(0, 10)
  const lately = sumOf(
    days.filter(({ day }) => day >= since),
    (day) => day.markets
  )
  const pace = Math.min(1, lately / recent / (markets / count))
  const net = sumOf(days, (day) => day.pnl) / qty
  const fee = sumOf(days, (day) => day.fees) / qty
  const ahead = lossesAhead(days) / count
  /** @param less What a contract makes less than it did in the test. */
  const daily = (less: number): Daily => {
    const made = days.map((day) => day.pnl - less * day.qty)
    const mean = sumOf(made, (one) => one) / count
    const spread =
      sumOf(made, (one) => (one - mean) ** 2) +
      (count - days.length) * mean ** 2
    const variance = spread / (count - 1) + ahead
    return {
      mean: pace * mean,
      // A day goes by without a trade as often as the pace says.
      variance: pace * variance + pace * (1 - pace) * mean ** 2,
      error: (pace ** 2 * variance) / count,
    }
  }
  const freedom = count - 1
  return {
    part,
    days,
    size: qty / markets,
    markets: (pace * markets) / count,
    edges: {
      whole: daily(0),
      // As `Edge` in `sim/day-book.ts`: a test that did no better has nothing to lose.
      half: daily(Math.max(0, net / 2)),
      none: daily(Math.max(0, net + fee)),
    },
    errors: studentInv(0.95, freedom) * Math.sqrt(freedom / (freedom - 2)),
  }
}

/** The months between two moments, each with the days of it that lie between them. */
function monthsBetween(
  startedTs: number,
  untilTs: number
): { month: string; days: number }[] {
  const months: { month: string; days: number }[] = []
  let from = startedTs
  do {
    const { year, month } = newYork(from)
    const next =
      fromNewYork(
        month === 12 ? year + 1 : year,
        month === 12 ? 1 : month + 1,
        1,
        0
      ) ?? untilTs
    const to = Math.max(from, Math.min(next, untilTs))
    months.push({
      month: newYorkDay(from).slice(0, 7),
      days: (to - from) / DAY,
    })
    from = next
  } while (from < untilTs)
  return months
}

/**
 * @param parts Each strategy of the run on each series that it trades.
 * @param trades The ledger of the run (`runLedger`).
 * @param run `untilTs` is when it ended, or now while it goes on.
 * @returns Null when a part of the run had no test of `RATIO_DAYS` days before it began, or none of them ever
 *   traded: then nothing was projected for the run.
 */
export function projectedMonths(
  parts: readonly TestedPart[],
  trades: readonly LedgerTrade[],
  seriesOf: (ticker: string) => string,
  { startedTs, untilTs }: { startedTs: number; untilTs: number }
): ProjectedMonths | null {
  const known: PartBefore[] = []
  for (const part of parts) {
    const before = part.test && daysBefore(part.test, startedTs)
    if (!before || before.count < RATIO_DAYS) return null
    const one = partBefore(part, before)
    if (one) known.push(one)
  }
  if (known.length === 0) return null
  const spans = monthsBetween(startedTs, untilTs)
  const last = spans.at(-1)?.month ?? ""
  const over = trades.flatMap((trade) => {
    if (trade.pnl === null) return []
    // A market can close just after the run ended.
    const month = newYorkDay(overTs(trade)).slice(0, 7)
    return [{ trade, made: trade.pnl, month: month < last ? month : last }]
  })
  /** Contracts in a market of these trades. Null without one. */
  const sizeIn = (
    some: typeof over,
    ofMarket: (ticker: string) => string
  ): number | null =>
    some.length === 0
      ? null
      : sumOf(some, ({ trade }) => trade.bought.qty) /
        new Set(some.map(({ trade }) => ofMarket(trade.ticker))).size
  const ladders = new Set(
    parts.flatMap(({ series, market }) => (market === "ladder" ? [series] : []))
  )
  const anySize = sizeIn(over, (ticker) =>
    marketOf(ticker, ladders.has(seriesOf(ticker)) ? "ladder" : "updown")
  )
  /** How much larger the bot bought than the test: by this month, or by the whole run, or by its other strategies. */
  const scaleOf = ({ part, size }: PartBefore, month: string): number => {
    const own = over.filter(
      ({ trade }) =>
        trade.leg === part.leg && seriesOf(trade.ticker) === part.series
    )
    const market = (ticker: string) => marketOf(ticker, part.market)
    const bought =
      sizeIn(
        own.filter((one) => one.month === month),
        market
      ) ??
      sizeIn(own, market) ??
      anySize ??
      0
    return bought / size
  }

  const endsOf = (
    edge: keyof PartBefore["edges"],
    { month, days }: { month: string; days: number }
  ): MonthEnds => {
    let [middle, margin] = [0, 0]
    for (const one of known) {
      const scale = scaleOf(one, month)
      const { mean, variance, error } = one.edges[edge]
      middle += scale * mean * days
      // Added up as they are and not as squares: coins rise and fall together (`compareTogether`).
      margin +=
        scale * one.errors * Math.sqrt(variance * days + error * days ** 2)
    }
    return {
      low: Math.round(middle - margin),
      middle: Math.round(middle),
      high: Math.round(middle + margin),
    }
  }

  const projectionOf = (span: { month: string; days: number }): Projection => {
    const [whole, half, none] = [
      endsOf("whole", span),
      endsOf("half", span),
      endsOf("none", span),
    ]
    return {
      ...{ whole, half, none },
      low: Math.min(whole.low, none.low),
      high: whole.high,
      tellsEdge: whole.low > none.high,
    }
  }

  const markets = sumOf(known, (one) => one.markets)
  const tested = known.flatMap(({ days }) => days)
  const names = tested.map(({ day }) => day).sort()
  return {
    basis: {
      from: names[0] ?? "",
      through: names.at(-1) ?? "",
      trades: sumOf(tested, (day) => day.trades),
    },
    months: spans.map((span): ProjectedMonth => {
      const own = over.filter(({ month }) => month === span.month)
      const made = sumOf(own, (one) => one.made)
      const projected = anySize === null ? null : projectionOf(span)
      const isEarly =
        span.days < RATIO_DAYS || markets * span.days < RATIO_TRADES
      return {
        ...span,
        ...{ trades: own.length, made, projected },
        verdict:
          projected === null || isEarly
            ? "too_early"
            : made < projected.low
              ? "below"
              : made > projected.high
                ? "above"
                : "within",
      }
    }),
  }
}
