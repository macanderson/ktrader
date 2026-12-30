/**
 * What the Backtest page says about the edge as it moved, and the points of its line.
 * Pure, so that every sentence is tested. The numbers are the engine's (`edgeOverTime`).
 */
import { FEWEST_DAYS } from "@ktrader/core/sim/robust"
import type { Checks } from "@ktrader/core/sim/robust"
import type { EdgeChartPoint } from "@ktrader/ui/kit/edge-chart"
import { dayWithin, eachDollars } from "@ktrader/ui/lib/format"

/** A moment of a day like "2026-12-29" that falls on the same day in New York. */
const noonOf = (day: string): number => Date.parse(`${day}T12:00:00Z`)

/** "made $0.033", "lost $0.011", or "broke even" for an amount that reads as nothing. */
function outcomeOf(net: number): string {
  const amount = eachDollars(Math.abs(net))
  if (!/[1-9]/.test(amount)) return "broke even"
  return `${net < 0 ? "lost" : "made"} ${amount}`
}

export interface EdgeStory {
  /** What a contract makes now, and what it made at its best. */
  sentence: string
  /**
   * Whether the edge fades, by the check of the newest days (`fadingOf`). The best of
   * many windows lies above the newest one by chance too, so the two amounts alone do
   * not say it. Null without a fall, and with too few days to say.
   */
  fall: string | null
  points: EdgeChartPoint[]
}

/** Null while there are not two points to draw a line through. */
export function edgeStory({
  edge: { points, now, best },
  window,
  fading,
}: Pick<Checks, "edge" | "window" | "fading">): EdgeStory | null {
  const [first, last] = [points[0], points.at(-1)]
  if (!first || !last || !best || first === last) return null
  const day = dayWithin(noonOf(last.day) - noonOf(first.day))
  const atBest = `At its best it ${outcomeOf(best.net)}, over the ${window} days up to ${day(noonOf(best.day))}.`
  const line = points.map(({ day, net, margin }) => ({
    ts: noonOf(day),
    net,
    margin,
  }))
  if (!now)
    return {
      sentence: `In the newest ${window} days the rule traded on fewer than ${FEWEST_DAYS} days, too few to say what a contract makes now. ${atBest}`,
      fall: null,
      points: line,
    }
  const newest = `Over the newest ${window} days a contract ${outcomeOf(now.net)}`
  const fell = outcomeOf(now.net) !== outcomeOf(best.net)
  const lower = "lower than the days before them by more than chance allows"
  return {
    sentence: fell
      ? `${newest}. ${atBest}`
      : `${newest}, its best over any ${window} days of this test.`,
    fall:
      fading.answer === "fading"
        ? `The edge is fading: the newest ${window} days are ${lower}.`
        : fading.answer === "holding" && fell
          ? `That fall can be chance: the newest ${window} days are not ${lower}.`
          : null,
    points: line,
  }
}
