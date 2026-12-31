/** What a run made in a month beside the projection of its tests, in words. The numbers come from `@ktrader/core/strategy/projected-months`. */
import type {
  MonthEdge,
  NothingProjected,
  ProjectedMonth,
  ProjectedMonths,
  Projection,
} from "@ktrader/core/strategy/projected-months"
import {
  dayOfYear,
  eachDollars,
  plainDollars,
  signedDollars,
} from "@ktrader/ui/lib/format"

export const MONTH_WORDS: Record<ProjectedMonth["verdict"], string> = {
  not_over: "Not over yet",
  too_early: "Too few trades to tell",
  low: "Low for all of the edge",
  high: "High for no edge",
  part: "Between all and none",
  unclear: "Cannot tell the edge from none",
}

/**
 * How often luck alone gives such a verdict. A verdict without its rate would read like a finding, and
 * among twelve months of a year one such month is no surprise. Null where the verdict says enough.
 */
export const MONTH_NOTES: Record<ProjectedMonth["verdict"], string | null> = {
  not_over: null,
  too_early: null,
  low: "About 1 month in 20 is this low with all of the edge",
  high: "About 1 month in 20 gets this high with no edge",
  part: "About 1 month in 20 is this low with all of the edge, and 1 in 20 this high with none",
  unclear: null,
}

/** What the range of a month is and what it leaves out, for the page and for the agent. */
export const MONTH_RANGE =
  "The range is what the tests from before the run say for as many markets as the bot traded in the month, at the size that it bought. Its low end is with no edge left and its high end with all the edge of the tests. It scales tests of small orders straight up, so it leaves out what a large order costs. When the stakes follow the account, the losses after a good start weigh more than the wins before it, so a month can end low in dollars without a weaker edge."

export const MONTH_VERDICT =
  "The verdict goes by what a contract made, with the same weight for every market, so the stakes and the number of trades do not move it. It is a weak one. Over a year a low month by luck is common, even with all of the edge. A month can miss that the edge is gone, and it mostly misses that half of it is."

/** Why a run has no projected months, for the page and for the agent. */
export const NOTHING_PROJECTED: Record<NothingProjected, string> = {
  short_test:
    "Nothing was projected for this run, because one of its strategies had no test of at least five days before it began.",
  never_traded:
    "Nothing was projected for this run, because its strategies never traded in their tests from before it began.",
}

/** The trades that no test had projected, so that what they made is not read as part of the month's comparison. Null without one. */
export const restWords = ({
  rest: { trades, made },
}: Pick<ProjectedMonth, "rest">): string | null =>
  trades === 0
    ? null
    : `Without ${signedDollars(made)} from ${trades.toLocaleString("en-US")} ${trades === 1 ? "trade" : "trades"} that no test projected`

/** How much of the month the run covers. Null for all of it. */
export const partOfMonth = ({
  days,
  isWhole,
}: Pick<ProjectedMonth, "days" | "isWhole">): string | null => {
  if (isWhole) return null
  const count = Math.round(days)
  return count === 0
    ? "Less than a day of it"
    : `${count} ${count === 1 ? "day" : "days"} of it`
}

/** "42 of 58": found, and as many as the tests had projected. */
export const marketsWords = ({
  markets,
}: Pick<ProjectedMonth, "markets">): string =>
  `${markets.found.toLocaleString("en-US")} of ${Math.round(markets.projected).toLocaleString("en-US")}`

/** The two ends that the verdict goes by. */
export const edgeWords = ({ whole, none }: MonthEdge): string =>
  `All of the edge from ${eachDollars(whole.low)}, none up to ${eachDollars(none.high)}`

/** "-$12.40 to $58.10": from no edge left to all the edge of the tests. */
export const projectedWords = ({
  low,
  high,
}: Pick<Projection, "low" | "high">): string =>
  `${plainDollars(low)} to ${plainDollars(high)}`

/** The middle with all the edge, with half of it and with none. */
export const middlesWords = ({ whole, half, none }: Projection): string =>
  [whole, half, none].map(({ middle }) => plainDollars(middle)).join(" / ")

const dayWords = (day: string): string =>
  dayOfYear(Date.parse(`${day}T12:00:00Z`))

/** What the projection rests on. It is about days before the run, so none of the run's own trades is in it. */
export const projectionSource = ({
  from,
  through,
  trades,
}: ProjectedMonths["basis"]): string =>
  `Projected from ${trades.toLocaleString("en-US")} trades of the tests, ${dayWords(from)} to ${dayWords(through)}, all from before the run. The strategies were chosen with some of these weeks in view, so new weeks can bring less.`
