/** What lies over a chart while somebody reads it: the line, the points and the box with the values. */
import { colorOf } from "./frame"
import type { Layout } from "./layout"
import { type Ink, PALETTES } from "./palette"
import type { Reading } from "./reading"
import { box, dotAt, escaped, lineTo, type Mark, toSvg } from "./scene"

export function overlayHtml(
  { frames, scene }: Layout,
  { spot, dots, band }: Reading,
  ink: Ink
): string {
  const palette = PALETTES[ink]
  const marks: Mark[] = []
  if (band)
    marks.push({
      kind: "path",
      d: box(
        band.x + 0.5,
        band.y + 0.5,
        Math.max(1, band.width - 1),
        Math.max(1, band.height - 1)
      ),
      stroke: palette.axis,
      width: 1.5,
    })
  else if (dots.length > 0 || frames.every(({ pane }) => !pane.across))
    for (const { box: area } of frames)
      marks.push({
        kind: "path",
        d: lineTo([
          [spot[0], area.y],
          [spot[0], area.y + area.height],
        ]),
        stroke: palette.axis,
        width: 1,
      })
  const [dot] = dots
  const [first] = frames
  // A dot is read on both axes.
  if (!band && dot && first?.pane.across?.kind === "numbers")
    marks.push({
      kind: "path",
      d: lineTo([
        [first.box.x, dot.spot[1]],
        [first.box.x + first.box.width, dot.spot[1]],
      ]),
      stroke: palette.axis,
      width: 1,
    })
  for (const { spot: at, hue, value } of dots)
    marks.push(
      {
        kind: "path",
        d: dotAt(at),
        stroke: palette.surface,
        width: 12,
        round: true,
      },
      {
        kind: "path",
        d: dotAt(at),
        stroke: colorOf(palette, hue, value),
        width: 8,
        round: true,
      }
    )
  return toSvg({ ...scene, marks }).replace('class="kc-svg"', 'class="kc-over"')
}

/** The values. Each has a piece of its colour beside it, and the number says its sign. */
export function tipHtml({ title, rows }: Reading, ink: Ink): string {
  const palette = PALETTES[ink]
  return `<div class="kc-tip" aria-hidden="true"><b>${escaped(title)}</b><table>${rows
    .map(
      ({ label, hue, value, text, more }) =>
        `<tr><td><span style="display:inline-block;width:10px;height:3px;margin-bottom:3px;background:${colorOf(palette, hue, value)}"></span></td><td>${escaped(label)}</td><td>${escaped(text)}${more ? `<small>${escaped(more)}</small>` : ""}</td></tr>`
    )
    .join("")}</table></div>`
}
