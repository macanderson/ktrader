/** What a run made in a month beside the projection of its tests, in words. The numbers come from `@ktrader/core/strategy/projected-months`. */
import type {
  ProjectedMonth,
  ProjectedMonths,
  Projection,
} from "@ktrader/core/strategy/projected-months"
import { dayOfYear, plainDollars } from "@ktrader/ui/lib/format"

export const MONTH_WORDS: Record<ProjectedMonth["verdict"], string> = {
  too_early: "Too early to tell",
  below: "Below the range",
  within: "In the range",
  above: "Above the range",
}

/** "-$12.40 to $58.10": from no edge left to all the edge of the tests. */
export const projectedWords = ({
  low,
  high,
}: Pick<Projection, "low" | "high">): string =>
  `${plainDollars(low)} to ${plainDollars(high)}`

/** The middle with all the edge, with half of it and with none. */
export const middlesWords = ({ whole, half, none }: Projection): string =>
  [whole, half, none].map(({ middle }) => plainDollars(middle)).join(" / ")

/**
 * What a month in the range says about the edge, because the range goes down to no edge at all: whether it
 * made less than all of the edge would, or that such a month cannot tell. Null where the verdict says enough.
 */
export function monthNote({
  verdict,
  made,
  projected,
}: Pick<ProjectedMonth, "verdict" | "made" | "projected">): string | null {
  if (verdict !== "within" || projected === null) return null
  if (made < projected.whole.low) return "Too low for all of the edge"
  return projected.tellsEdge ? null : "Cannot tell the edge from none"
}

const dayWords = (day: string): string =>
  dayOfYear(Date.parse(`${day}T12:00:00Z`))

/** What the projection rests on. It is about days before the run, so none of the run's own trades is in it. */
export const projectionSource = ({
  from,
  through,
  trades,
}: ProjectedMonths["basis"]): string =>
  `Projected from ${trades.toLocaleString("en-US")} trades of the tests, ${dayWords(from)} to ${dayWords(through)}, all from before the run. The strategies were chosen with some of these weeks in view, so new weeks can bring less.`
