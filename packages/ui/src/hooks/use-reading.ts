import * as React from "react"

import { nearest } from "@ktrader/ui/lib/chart"

/**
 * Reads one point of a chart: move or tap with a pointer, or use the arrow keys.
 * Spread `props` on the plot. `index` is null while nothing is being read.
 */
export function useReading(
  /** Where each point sits, in percent of the plot's width. */
  positions: readonly number[]
) {
  const [picked, setPicked] = React.useState<number | null>(null)
  const last = positions.length - 1
  // The data can shrink while somebody is reading it.
  const index = picked === null || last < 0 ? null : Math.min(picked, last)

  const readAt = (event: React.PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width === 0 || last < 0) return
    setPicked(
      nearest(positions, ((event.clientX - box.left) / box.width) * 100)
    )
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    const from = index ?? last + 1
    const target: Partial<Record<string, number>> = {
      ArrowLeft: from - 1,
      ArrowRight: index === null ? 0 : from + 1,
      Home: 0,
      End: last,
    }
    if (event.key === "Escape") return setPicked(null)
    const next = target[event.key]
    if (next === undefined || last < 0) return
    event.preventDefault()
    setPicked(Math.min(last, Math.max(0, next)))
  }

  return {
    index,
    props: {
      tabIndex: 0,
      onPointerDown: readAt,
      onPointerMove: readAt,
      // A finger leaves as soon as it lifts. What it tapped stays until the next tap, Escape or blur.
      onPointerLeave: (event: React.PointerEvent<HTMLElement>) => {
        if (event.pointerType !== "touch") setPicked(null)
      },
      // The tap became a scroll.
      onPointerCancel: () => setPicked(null),
      onBlur: () => setPicked(null),
      onKeyDown,
    },
  }
}
