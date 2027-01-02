/** The axes of a pane: what it is measured in, its grid, its marks and its level lines. */
import type { ChartPane } from "@ktrader/capabilities/chart"

import { bandOf, type Frame, paletteOf } from "./frame"
import { place, timeMarks, valueMarks } from "./scale"
import { fitted, lineTo, type Mark, type TextMark, widthOf } from "./scene"
import { namesOf } from "./series"
import { axisTitle, clockWords, onAxis } from "./words"

const SIZE = 11

/** Too narrow for names beside bars: they stand above them then, where they fit whole. */
export const isNarrow = (width: number): boolean => width < 480
/** What such a name takes of the height of its bars. */
export const NAME_ROOM = 15

export interface Gutter {
  left: number
  /** Null: as much as the values need. */
  right: number | null
  bottom: number
}

const longest = (words: readonly string[]): number =>
  Math.max(0, ...words.map((word) => widthOf(word, SIZE)))

const isOrdered = ({ across }: ChartPane): boolean =>
  across?.kind === "names" && across.ordered === true

/**
 * Whether the names stand on the left and the bars go to the right: a name has to be read
 * whole, and a phone is narrow.
 */
export function flips(pane: ChartPane, width: number): boolean {
  const names = namesOf(pane)
  if (!pane.series.some(({ style }) => style === "bars")) return false
  if (names.length === 0 || isOrdered(pane)) return false
  return longest(names) + 10 > (width - 60) / names.length
}

export function gutterOf(
  pane: ChartPane,
  flipped: boolean,
  {
    width,
    isLast,
    isShared,
  }: { width: number; isLast: boolean; isShared: boolean }
): Gutter {
  const [first] = pane.series
  if (first?.style === "cells")
    return {
      left: Math.min(width * 0.35, longest(first.rows) + 8),
      right: 0,
      bottom: 38,
    }
  if (flipped)
    return {
      left: isNarrow(width)
        ? 0
        : Math.min(width * 0.4, longest(namesOf(pane)) + 10),
      right: 46,
      bottom: 20,
    }
  return { left: 0, right: null, bottom: isShared && !isLast ? 0 : 38 }
}

export function axisMarks(
  frame: Frame,
  { isLast, isShared, top }: { isLast: boolean; isShared: boolean; top: number }
): { under: Mark[]; over: Mark[] } {
  const { pane, box, flipped } = frame
  const palette = paletteOf(frame)
  const right = box.x + box.width
  const bottom = box.y + box.height
  const text = (
    words: string,
    x: number,
    y: number,
    anchor: TextMark["anchor"] = "start"
  ): TextMark => ({
    kind: "text",
    text: words,
    x,
    y,
    anchor,
    color: palette.text,
    size: SIZE,
  })
  const line = (
    spots: readonly (readonly [number, number])[],
    stroke = palette.grid
  ): Mark => ({
    kind: "path",
    d: lineTo(spots),
    stroke,
    width: frame.ink === "print" ? 0.5 : 1,
  })
  const title = text(
    fitted(axisTitle(pane.unit, pane.title), SIZE, right - 1),
    1,
    top + 11
  )
  if (pane.series[0]?.style === "cells")
    return {
      under: [title],
      over: [
        ...pane.series[0].rows.map((row, at) =>
          text(
            fitted(row, SIZE, box.x - 6),
            box.x - 7,
            box.y +
              ((at + 0.5) * box.height) / Math.max(1, namesCount(pane)) +
              4,
            "end"
          )
        ),
        ...nameLabels(frame, text),
      ],
    }

  const under: Mark[] = [title]
  const over: Mark[] = []
  const { values } = frame
  const count = flipped ? box.width / 84 : Math.max(2, box.height / 46)
  const { marks, step } = valueMarks(values, count)
  for (const value of marks) {
    const at = place(values, value)
    const words = onAxis(value, pane.unit, step)
    if (flipped) {
      under.push(
        line([
          [at, box.y],
          [at, bottom],
        ])
      )
      over.push(text(words, at, bottom + 14, "middle"))
    } else {
      under.push(
        line([
          [box.x, at],
          [right, at],
        ])
      )
      over.push(text(words, right + 7, at + 4))
    }
  }
  if (values.from <= 0 && values.to >= 0) {
    const at = place(values, 0)
    over.push(
      line(
        flipped
          ? [
              [at, box.y],
              [at, bottom],
            ]
          : [
              [box.x, at],
              [right, at],
            ],
        palette.axis
      )
    )
  }
  for (const level of pane.levels) {
    const at = place(values, level.value)
    over.push({
      kind: "path",
      d: lineTo(
        flipped
          ? [
              [at, box.y],
              [at, bottom],
            ]
          : [
              [box.x, at],
              [right, at],
            ]
      ),
      stroke: palette.text,
      width: 1.25,
      dash: [6, 4],
    })
    if (!flipped)
      over.push({
        ...text(
          `${level.label} ${onAxis(level.value, pane.unit, Number.isInteger(level.value) ? 1 : step / 10)}`,
          box.x + 4,
          at - box.y < 18 ? at + 13 : at - 5
        ),
        color: palette.strong,
        halo: palette.surface,
      })
  }

  if (pane.across?.kind === "names") {
    if (flipped)
      over.push(
        ...namesOf(pane).map((name, at) =>
          frame.isNarrow
            ? {
                ...text(
                  fitted(name, SIZE, box.width),
                  1,
                  place(frame.along, at) + 12
                ),
                halo: palette.surface,
              }
            : text(
                fitted(name, SIZE, box.x - 8),
                box.x - 8,
                place(frame.along, at + 0.5) + 4,
                "end"
              )
        )
      )
    else over.push(...nameLabels(frame, text))
  } else {
    under.push(...acrossGrid(frame, line))
    if (isLast || !isShared) over.push(...acrossLabels(frame, text))
  }
  return { under, over }
}

const namesCount = ({ series }: ChartPane): number =>
  series[0]?.style === "cells" ? series[0].rows.length : 1

type Text = (
  words: string,
  x: number,
  y: number,
  anchor?: TextMark["anchor"]
) => TextMark

/** The title of the lower axis, below its marks. */
const below = ({ box }: Frame, text: Text, title: string): TextMark =>
  text(
    fitted(title, SIZE, box.width),
    box.x + box.width / 2,
    box.y + box.height + 32,
    "middle"
  )

/** Every name, or every second, third and so on where they would touch. */
function nameLabels(frame: Frame, text: Text): TextMark[] {
  const { pane, box, along } = frame
  const names = namesOf(pane)
  const band = bandOf(frame)
  const isCategory = !isOrdered(pane)
  const every = isCategory
    ? 1
    : Math.max(1, Math.ceil((longest(names) + 8) / band))
  const labels = names.flatMap((name, at) => {
    const x = place(along, at + 0.5)
    if (at % every !== 0 || x < box.x || x > box.x + box.width) return []
    const words = isCategory ? fitted(name, SIZE, band - 4) : name
    const half = widthOf(words, SIZE) / 2
    return [
      text(
        words,
        Math.min(box.x + box.width + 6 - half, Math.max(half, x)),
        box.y + box.height + 16,
        "middle"
      ),
    ]
  })
  const [first] = pane.series
  const title = [
    pane.across?.title ?? "",
    ...(first?.style === "cells"
      ? [`Down: ${first.down.toLowerCase().replace("new york", "New York")}`]
      : []),
  ]
    .filter((words) => words !== "")
    .join(". ")
  return title === "" ? labels : [...labels, below(frame, text, title)]
}

function acrossMarks(frame: Frame): { at: number; words: string }[] {
  const { pane, along, box } = frame
  const { across } = pane
  if (across?.kind !== "numbers") {
    const marks = timeMarks(along, Math.max(2, box.width / 78))
    return marks.map(({ at, isDay }) => ({
      at,
      words: clockWords(at, isDay === true),
    }))
  }
  if (across.unit === "hour") {
    const every = box.width < 420 ? 6 : 3
    return Array.from({ length: 24 / every + 1 }, (_, at) => at * every)
      .filter((at) => at >= along.from && at <= along.to)
      .map((at) => ({ at, words: onAxis(at, "hour", 1) }))
  }
  const { marks, step } = valueMarks(along, Math.max(2, box.width / 84))
  return marks.map((at) => ({ at, words: onAxis(at, across.unit, step) }))
}

const acrossGrid = (
  frame: Frame,
  line: (spots: readonly (readonly [number, number])[]) => Mark
): Mark[] =>
  acrossMarks(frame).map(({ at }) => {
    const x = place(frame.along, at)
    return line([
      [x, frame.box.y],
      [x, frame.box.y + frame.box.height],
    ])
  })

function acrossLabels(frame: Frame, text: Text): TextMark[] {
  const { box, along, pane } = frame
  let end = Number.NEGATIVE_INFINITY
  const labels = acrossMarks(frame).flatMap(({ at, words }) => {
    const half = widthOf(words, SIZE) / 2
    const x = Math.min(
      box.x + box.width + 30 - half,
      Math.max(half, place(along, at))
    )
    if (x - half < end + 6) return []
    end = x + half
    return [text(words, x, box.y + box.height + 16, "middle")]
  })
  const { across } = pane
  return [
    ...labels,
    below(
      frame,
      text,
      across?.kind === "numbers"
        ? axisTitle(across.unit, across.title)
        : "New York time"
    ),
  ]
}
