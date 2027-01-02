/** Which part of the axis is looked at after a zoom or a pan. Never beyond its ends, and never so little that nothing is there. */
import type { Layout, View } from "./layout"
import { isOverTime, namesOf, stepOf } from "./series"

/** The smallest part that still says something: some points, names or a hundredth of the numbers. */
function leastOf({ frames, whole }: Layout): number {
  const all = whole.to - whole.from
  const [first] = frames
  if (!first) return all
  if (namesOf(first.pane).length > 0) return Math.min(all, 3)
  const steps = frames.flatMap(({ pane }) =>
    pane.series.flatMap((one) => (isOverTime(one) ? [stepOf(one)] : []))
  )
  const step = Math.min(...steps)
  return Number.isFinite(step) ? Math.min(all, step * 5) : all / 100
}

const within = (
  from: number,
  size: number,
  whole: View
): View | null => {
  const all = whole.to - whole.from
  if (size >= all * 0.999) return null
  const start = Math.min(whole.to - size, Math.max(whole.from, from))
  return { from: start, to: start + size }
}

/** `factor` 2 shows half as much. What lies at `share` of the width stays there. */
export function zoomedView(
  layout: Layout,
  view: View | null,
  factor: number,
  share: number
): View | null {
  const { whole } = layout
  const now = view ?? whole
  const size = Math.max(leastOf(layout), (now.to - now.from) / factor)
  return within(now.from + (now.to - now.from - size) * share, size, whole)
}

/** From where it began, by a share of the width. */
export function movedView(
  { whole }: Layout,
  from: View | null,
  by: number
): View | null {
  if (from === null) return null
  const size = from.to - from.from
  return within(from.from + size * by, size, whole)
}

/** What somebody drew a box around. Too small a box was a click. */
export function chosenView(
  layout: Layout,
  view: View | null,
  a: number,
  b: number
): View | null {
  const now = view ?? layout.whole
  const size = now.to - now.from
  const [low, high] = [Math.min(a, b), Math.max(a, b)]
  const wanted = Math.max(leastOf(layout), (high - low) * size)
  return within(
    now.from + ((low + high) / 2) * size - wanted / 2,
    wanted,
    layout.whole
  )
}
