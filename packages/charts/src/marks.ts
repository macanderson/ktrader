/** Everything that the series of one pane show. */
import type { Frame } from "./frame"
import { allBars, cellMarks, joinedMarks } from "./marks-names"
import { binMarks, dotMarks } from "./marks-numbers"
import { candleMarks, columnMarks, lineMarks } from "./marks-time"
import type { Mark } from "./scene"

/** The first one lies on top. */
export function seriesMarks(frame: Frame): Mark[] {
  const { pane, shown } = frame
  const own = shown.toReversed().flatMap((place_): Mark[] => {
    const one = pane.series[place_]
    switch (one?.style) {
      case undefined:
      case "bars":
        return []
      case "candles":
        return candleMarks(frame, one)
      case "columns":
        return columnMarks(frame, one)
      case "line":
      case "area":
      case "steps":
        return lineMarks(frame, one, place_)
      case "joined":
        return joinedMarks(frame, one, place_)
      case "cells":
        return cellMarks(frame, one)
      case "bins":
        return binMarks(frame, one)
      case "dots":
        return dotMarks(frame, one)
    }
  })
  return [...allBars(frame), ...own]
}
