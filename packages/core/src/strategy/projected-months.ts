/**
 * What a run made in each month beside what the tests of its strategies say for that month. A
 * projection is only as good as this comparison says. It goes by the days of the tests from before
 * the run began, so no trade of the run is in it, and a test that is made again later changes nothing.
 *
 * The profit of a month is three things, and each has its own answer:
 *
 * - **How many markets**: `found` beside `projected`. A projection takes as many as in the tests, or as in
 *   their last `RECENT_DAYS` days where that is fewer, as the replays of the K scores do. No range
 *   comes with it: how often a strategy finds a trade drifts from month to month, and the days of a
 *   test cannot say how far.
 * - **The edge**: `edge` has what a contract made, every market weighing the same, against the ends with all
 *   the edge and with none. `verdict` goes by it alone. In dollars it would lean: a stake that follows the
 *   account is largest after the wins, so the losses that follow weigh more than the wins before them.
 * - **How much was bought**: `projected` is the same range in dollars, at the bot's own sizes. It describes
 *   the month and judges nothing. It scales a test of small orders straight up, without what a large one costs.
 *
 * Both ranges are worked out at the number of markets that the bot found in the month. The month has passed,
 * so nobody has to guess it, and a month with more or fewer trades than the tests says nothing about the edge by that.
 * They cover how the days of the tests differ, how far their average itself can be off, and the losses
 * that a test of dear contracts has not seen yet (`lossesAhead`). A New York day is one observation. It is
 * an even range around the average, so it is rough while a month is short.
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
import { replayedLedger } from "./compare"

const DAY = 86_400_000

/**
 * With so much of the edge 5 of 100 months make less than `low` and 5 of 100 more than `high`. That holds
 * at the number of markets that the ends were worked out for, and at no other.
 */
export interface MonthEnds {
  low: number
  middle: number
  high: number
}

/** The ends with all the edge of the tests, with half of it, and with none: a contract then loses its fee on average and no more. */
export interface EdgeEnds {
  whole: MonthEnds
  half: MonthEnds
  none: MonthEnds
}

/** In `Micros`, at the sizes that the bot bought. */
export interface Projection extends EdgeEnds {
  /** The range to lead with: the lowest end of the three, and the high end of all the edge. */
  low: Micros
  high: Micros
}

/** What a contract made after its fees, in `Price` units and not rounded. Every market weighs the same, whatever the bot bought in it. */
export interface MonthEdge extends EdgeEnds {
  made: number
}

/**
 * What a month says about the edge:
 * - `not_over`: the month goes on, and so does the run.
 * - `too_early`: fewer than `RATIO_DAYS` days or `RATIO_TRADES` markets.
 * - `low`: with all of the edge, 5 of 100 months are this low.
 * - `high`: with no edge, 5 of 100 months get this high.
 * - `part`: both of these.
 * - `unclear`: neither, so it cannot tell all of the edge from none.
 */
export type MonthVerdict =
  "not_over" | "too_early" | "low" | "high" | "part" | "unclear"

export interface ProjectedMonth {
  /** In New York, as "2026-12". */
  month: string
  /** The part of the month that the run covers, in days, and whether that is all of it. */
  days: number
  isWhole: boolean
  /** The trades that were over in it and what they made after fees, of the strategies that traded in their tests: the same ones as in the range and the verdict. */
  trades: number
  made: Micros
  /** The other trades that were over in it, of strategies that never traded in their tests: nothing was projected for them. */
  rest: { trades: number; made: Micros }
  /** Markets of `trades`, and as many as the tests had projected. */
  markets: { found: number; projected: number }
  /** Both null for a month without such a market. */
  projected: Projection | null
  edge: MonthEdge | null
  verdict: MonthVerdict
}

export interface ProjectedMonths {
  /** The days of the tests before the run, all strategies together: the first and the last day as "2026-12-01", and the trades. */
  basis: { from: string; through: string; trades: number }
  /** The first month first. */
  months: ProjectedMonth[]
}

/**
 * Why nothing was projected for a run:
 * - `short_test`: one of its strategies had no test of `RATIO_DAYS` days before it began.
 * - `never_traded`: all of them had one, and none of them traded in it.
 */
export type NothingProjected = "short_test" | "never_traded"

/** When a run traded. */
export interface RunSpan {
  startedTs: number
  /** When it ended, or now while it goes on. */
  untilTs: number
  /** Whether it can still trade, and the time now. A month is over with the run or with the calendar. */
  isOn: boolean
  now: number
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
  /** Markets a day in the test, and at the pace that a projection takes. */
  tested: number
  projected: number
  edges: Record<keyof EdgeEnds, Daily>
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
    return { mean, variance, error: variance / count }
  }
  const freedom = count - 1
  return {
    part,
    days,
    size: qty / markets,
    tested: markets / count,
    projected: Math.min(markets / count, lately / recent),
    edges: {
      whole: daily(0),
      // As `Edge` in `sim/day-book.ts`: a test that did no better has nothing to lose.
      half: daily(Math.max(0, net / 2)),
      none: daily(Math.max(0, net + fee)),
    },
    errors: studentInv(0.95, freedom) * Math.sqrt(freedom / (freedom - 2)),
  }
}

interface Span {
  month: string
  days: number
  isWhole: boolean
  isOver: boolean
}

/** The New York months of a run, each with the days of it that the run covers. */
function monthsOf({ startedTs, untilTs, isOn, now }: RunSpan): Span[] {
  const months: Span[] = []
  let from = startedTs
  do {
    const { year, month } = newYork(from)
    const first = fromNewYork(year, month, 1, 0) ?? from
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
      isWhole: from === first && to === next,
      isOver: !isOn || now >= next,
    })
    from = next
  } while (from < untilTs)
  return months
}

/** What the bot did in one month with one strategy on one series. */
interface Traded {
  one: PartBefore
  markets: number
  /** Contracts in a market. */
  size: number
  /** What a contract made in each market, added up. */
  each: number
}

/**
 * The ends of a month of so many days, at the number of markets found in it.
 * @param scaleOf How many times the size of the test counts.
 */
function endsAt(
  traded: readonly Traded[],
  days: number,
  edge: keyof EdgeEnds,
  scaleOf: (part: Traded) => number
): MonthEnds {
  let [middle, margin] = [0, 0]
  for (const part of traded) {
    const { one, markets } = part
    const { mean, variance, error } = one.edges[edge]
    /** Markets in the month for one in as many days of the test. */
    const pace = markets / (one.tested * days)
    // In a quieter month some days go by without a trade.
    const quiet = Math.max(0, pace * (1 - pace)) * mean ** 2
    middle += scaleOf(part) * pace * mean * days
    // Added up as they are and not as squares: coins rise and fall together (`compareTogether`).
    margin +=
      scaleOf(part) *
      one.errors *
      Math.sqrt(
        (pace * variance + quiet) * days + pace ** 2 * error * days ** 2
      )
  }
  return { low: middle - margin, middle, high: middle + margin }
}

const eachEdge = (
  endsOf: (edge: keyof EdgeEnds) => MonthEnds,
  of: (value: number) => number
): EdgeEnds => {
  const ends = (edge: keyof EdgeEnds): MonthEnds => {
    const { low, middle, high } = endsOf(edge)
    return { low: of(low), middle: of(middle), high: of(high) }
  }
  return { whole: ends("whole"), half: ends("half"), none: ends("none") }
}

function projectionOf(traded: readonly Traded[], days: number): Projection {
  const ends = eachEdge(
    (edge) => endsAt(traded, days, edge, ({ one, size }) => size / one.size),
    Math.round
  )
  return {
    ...ends,
    low: Math.min(ends.whole.low, ends.none.low),
    high: ends.whole.high,
  }
}

/** The same with one contract in every market, for one contract. */
function edgeOf(traded: readonly Traded[], days: number): MonthEdge {
  const markets = sumOf(traded, (part) => part.markets)
  return {
    made: sumOf(traded, (part) => part.each) / markets,
    ...eachEdge(
      (edge) => endsAt(traded, days, edge, ({ one }) => 1 / one.size),
      (sum) => sum / markets
    ),
  }
}

function verdictOf(
  { days, isOver }: Span,
  found: number,
  edge: MonthEdge | null
): MonthVerdict {
  if (!isOver) return "not_over"
  if (edge === null || days < RATIO_DAYS || found < RATIO_TRADES)
    return "too_early"
  const isLow = edge.made < edge.whole.low
  const isHigh = edge.made > edge.none.high
  if (isLow && isHigh) return "part"
  return isLow ? "low" : isHigh ? "high" : "unclear"
}

/**
 * @param parts Each strategy of the run on each series that it trades.
 * @param trades The ledger of the run (`runLedger`).
 */
export function projectedMonths(
  parts: readonly TestedPart[],
  trades: readonly LedgerTrade[],
  seriesOf: (ticker: string) => string,
  run: RunSpan
): ProjectedMonths | NothingProjected {
  const known: PartBefore[] = []
  for (const part of parts) {
    const before = part.test && daysBefore(part.test, run.startedTs)
    if (!before || before.count < RATIO_DAYS) return "short_test"
    const one = partBefore(part, before)
    if (one) known.push(one)
  }
  if (known.length === 0) return "never_traded"
  const spans = monthsOf(run)
  const last = spans.at(-1)?.month ?? ""
  const over = trades.flatMap((trade) => {
    if (trade.pnl === null) return []
    // A market can close just after the run ended.
    const month = newYorkDay(overTs(trade)).slice(0, 7)
    const one = known.find(
      ({ part }) =>
        part.leg === trade.leg && part.series === seriesOf(trade.ticker)
    )
    return [{ trade, one, made: trade.pnl, month: month < last ? month : last }]
  })
  /** From the trades of the month alone, so that no later one moves the range of a month that is over. */
  const tradedOf = (own: typeof over): Traded[] =>
    known.flatMap((one) => {
      const markets = new Map<string, { qty: number; made: number }>()
      const its = own.flatMap((each) => (each.one === one ? each.trade : []))
      for (const { ticker, qty, pnl } of replayedLedger(its)) {
        const name = marketOf(ticker, one.part.market)
        const sum = markets.get(name) ?? { qty: 0, made: 0 }
        sum.qty += qty
        sum.made += pnl
        markets.set(name, sum)
      }
      const all = [...markets.values()]
      if (all.length === 0) return []
      return [
        {
          ...{ one, markets: all.length },
          size: sumOf(all, ({ qty }) => qty) / all.length,
          each: sumOf(all, ({ qty, made }) => made / qty),
        },
      ]
    })

  const tested = known.flatMap(({ days }) => days)
  const names = tested.map(({ day }) => day).sort()
  return {
    basis: {
      from: names[0] ?? "",
      through: names.at(-1) ?? "",
      trades: sumOf(tested, (day) => day.trades),
    },
    months: spans.map((span): ProjectedMonth => {
      const { month, days, isWhole } = span
      const all = over.filter((one) => one.month === month)
      const own = all.filter(({ one }) => one !== undefined)
      const rest = all.filter(({ one }) => one === undefined)
      const traded = days > 0 ? tradedOf(own) : []
      const found = sumOf(traded, (part) => part.markets)
      const edge = found === 0 ? null : edgeOf(traded, days)
      return {
        ...{ month, days, isWhole },
        trades: own.length,
        made: sumOf(own, ({ made }) => made),
        rest: { trades: rest.length, made: sumOf(rest, ({ made }) => made) },
        markets: {
          found,
          projected: sumOf(known, (one) => one.projected) * days,
        },
        projected: found === 0 ? null : projectionOf(traded, days),
        edge,
        verdict: verdictOf(span, found, edge),
      }
    }),
  }
}
