/**
 * What a projection in dollars says and what it rests on, the same for the agent
 * (`plainMoney` in `server/capabilities/plain.ts`) and for the pages (`KScoresView`). It leads with the range: from the low end with no edge left to the high end
 * with the edge of the test. The middle comes after it, never alone. The numbers are
 * worked out in `@ktrader/core/sim/k-scores`.
 */
import type { KScores, TestBasis } from "@ktrader/core/account"
import {
  became,
  betweenDollars,
  betweenEach,
  dayWithin,
  decimal,
  eachDollars,
  plainDollars,
} from "@ktrader/ui/lib/format"

/** From here on the last four weeks were so much quieter than the whole test that it has to be said. */
const QUIETER = 0.9

/** The weaker edges of a projection. Null for a test that made nothing: it has no edge to lose. */
const weakerOf = ({ weaker, basis }: KScores) =>
  weaker && (basis === undefined || basis.net > 0) ? weaker : null

/** The low and the high end of a projection, both without the 5 of 100 replays that ended past them. */
export const endsOf = (scores: KScores): { low: number; high: number } => ({
  low: Math.min(scores.low, weakerOf(scores)?.none.low ?? scores.low),
  high: scores.high,
})

/**
 * How many trades a projection takes, as the replays do (`TestBasis.lately`). A range holds at this
 * count only, and nobody knows the count of the days to come, so it stands at every range. Null for
 * scores from before they said it.
 */
export function countWords({ basis }: KScores): string | null {
  if (!basis) return null
  const { tradesADay, lately } = basis
  const count = Math.round(30 * Math.min(tradesADay, lately))
  return `at ${count.toLocaleString("en-US")} ${count === 1 ? "trade" : "trades"} a month, as in ${lately < tradesADay ? "the last four weeks of the test" : "the whole test"}`
}

/** The two ends with their days and their count, for a list. A whole sentence, so it needs a line that can break: "$52 to $840 in 90 days, at 375 trades a month, as in the whole test". */
export function endsWords(scores: KScores): string {
  const { low, high } = endsOf(scores)
  const count = countWords(scores)
  return `${plainDollars(low)} to ${plainDollars(high)} in ${scores.days} days${count === null ? "" : `, ${count}`}`
}

export interface ProjectionWords {
  /** "In 90 days $100 became between $52 and $840, at 375 trades a month, as in the whole test". */
  range: string
  /** What the two ends stand for, and what the middle was. */
  inside: string
  /** The days, the trades, the margin, the pace and the order books behind it. Null for scores from before they said it. */
  source: string | null
  /** The source in a few words, for a page to show beside the range at all times. */
  mark: string
}

export function projectionWords(scores: KScores): ProjectionWords {
  const { start, days, paths, middle, basis } = scores
  const { low, high } = endsOf(scores)
  const weaker = weakerOf(scores)
  const count = countWords(scores)
  const left = `${paths.toLocaleString("en-US")} replays, without the worst and the best 5 of 100`
  return {
    range: `In ${days} days ${plainDollars(start)} became ${betweenDollars(low, high)}${count === null ? "" : `, ${count}`}`,
    inside: weaker
      ? `The low end is with no edge left, the high end with all the edge of the test, each from ${left}. In the middle it was ${plainDollars(weaker.none.middle)} with no edge, ${plainDollars(weaker.half.middle)} with half of it and ${plainDollars(middle)} with all of it.`
      : `That is the range of ${left}. In the middle ${became(start, middle)}.`,
    source: basis ? sourceWords(basis) : null,
    mark: basis
      ? basis.isLocked
        ? "From the locked weeks, tested once the rule was final"
        : "From weeks that the rule was chosen on"
      : "From an older test that does not say what it rests on",
  }
}

function sourceWords({
  from,
  to,
  trades,
  tradingDays,
  net,
  margin,
  tradesADay,
  lately,
  isLocked,
  looks,
}: TestBasis): string {
  const day = dayWithin(to - from)
  const count = (of: number) => of.toLocaleString("en-US")
  return [
    `It rests on ${count(trades)} trades on ${count(tradingDays)} days, from ${day(from)} to ${day(to)}.`,
    `They ${net < 0 ? "lost" : "made"} ${eachDollars(Math.abs(net))} on each contract after fees, and the true average is most likely ${betweenEach(net, margin)}.`,
    // Being locked proves only that the rule was committed before its look (`TestBasis.isLocked`).
    isLocked
      ? "These are the locked weeks, and the rule was final before it was tested on them. The results of other rules on the same weeks can have shaped it, so new weeks can bring less."
      : "The rule was chosen with some of these weeks in view, so new weeks can bring less.",
    ...(lately < QUIETER * tradesADay
      ? [
          `It trades as often as in the last four weeks of the test: ${decimal(lately, 1)} times a day, not ${decimal(tradesADay, 1)}.`,
        ]
      : []),
    looks === null
      ? "Not every order of this test was held to what an order book offered, so large sums can be too high."
      : `No order buys more than the order books offered at ${count(looks)} signals of your bots.`,
  ].join(" ")
}
