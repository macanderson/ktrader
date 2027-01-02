/**
 * What a chart is made of before it is drawn: lines, shapes and words at their place, in
 * pixels. `toSvg` writes them for a page and for paper, `paint` in `picture.ts` puts the same
 * ones on a canvas for a PNG. So both look alike, and a test reads them without a browser.
 */

export interface PathMark {
  kind: "path"
  /** As in SVG. A canvas reads the same words with `Path2D`. */
  d: string
  stroke?: string
  width?: number
  dash?: readonly number[]
  fill?: string
  /** Lines with round ends: a path of points without length is then one of dots. */
  round?: boolean
}
export interface TextMark {
  kind: "text"
  x: number
  y: number
  text: string
  color: string
  size: number
  anchor: "start" | "middle" | "end"
  strong?: boolean
  /** A band of this colour around the letters, where they lie on lines. */
  halo?: string
}
export interface ClipMark {
  kind: "clip"
  x: number
  y: number
  width: number
  height: number
  marks: Mark[]
}
/** Marks that were laid out at the corner of a drawing of their own, moved to their place in another one. */
export interface GroupMark {
  kind: "group"
  by: Spot
  marks: Mark[]
}
export type Mark = PathMark | TextMark | ClipMark | GroupMark

export interface Scene {
  width: number
  height: number
  marks: Mark[]
}

const ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
}
/** Words that can stand in HTML and in an attribute. Names come from people and agents. */
export const escaped = (text: string): string =>
  text.replace(/[&<>"']/g, (letter) => ENTITIES[letter] ?? "")

export const short = (value: number): number => Math.round(value * 100) / 100

function markSvg(mark: Mark): string {
  switch (mark.kind) {
    case "clip": {
      const { x, y, width, height } = mark
      const box = `x="${short(x)}" y="${short(y)}" width="${short(width)}" height="${short(height)}"`
      // A picture within the picture cuts off what leaves it, without an id that two charts could share.
      return `<svg ${box} viewBox="${[x, y, width, height].map(short).join(" ")}" overflow="hidden">${mark.marks.map(markSvg).join("")}</svg>`
    }
    case "group":
      return `<g transform="translate(${mark.by.map(short).join(" ")})">${mark.marks.map(markSvg).join("")}</g>`
    case "path": {
      const { d, stroke, width = 1, dash, fill = "none", round } = mark
      return `<path d="${d}" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="${width}"` : ""}${dash?.length ? ` stroke-dasharray="${dash.join(" ")}"` : ""}${round ? ` stroke-linecap="round" stroke-linejoin="round"` : ""}/>`
    }
    case "text": {
      const { x, y, text, color, size, anchor, strong, halo } = mark
      return `<text x="${short(x)}" y="${short(y)}" fill="${color}" font-size="${size}" text-anchor="${anchor}"${strong ? ` font-weight="600"` : ""}${halo ? ` stroke="${halo}" stroke-width="3" stroke-linejoin="round" paint-order="stroke"` : ""}>${escaped(text)}</text>`
    }
  }
}

/** `label`: what a screen reader says instead. Left out, it skips the picture. */
export const toSvg = (
  { width, height, marks }: Scene,
  label?: string
): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" class="kc-svg" viewBox="0 0 ${short(width)} ${short(height)}" width="${short(width)}" height="${short(height)}" ${label === undefined ? `aria-hidden="true"` : `role="img" aria-label="${escaped(label)}"`}>${marks.map(markSvg).join("")}</svg>`

/* Paths */

export type Spot = readonly [x: number, y: number]

export const lineTo = (spots: readonly Spot[]): string =>
  spots.map(([x, y], at) => `${at ? "L" : "M"}${short(x)} ${short(y)}`).join("")
export const closed = (spots: readonly Spot[]): string => `${lineTo(spots)}Z`
export const box = (x: number, y: number, width: number, height: number) =>
  closed([
    [x, y],
    [x + width, y],
    [x + width, y + height],
    [x, y + height],
  ])

/** A dot for a path that is drawn with round ends. */
export const dotAt = ([x, y]: Spot): string =>
  `M${short(x)} ${short(y)}L${short(x + 0.01)} ${short(y)}`

/** Slanted or level lines within a box, for paper. */
export function hatch(
  x: number,
  y: number,
  width: number,
  height: number,
  slant: 1 | -1 | 0,
  gap = 5
): string {
  const lines: string[] = []
  if (slant === 0) {
    for (let at = gap / 2; at < height; at += gap)
      lines.push(
        lineTo([
          [x, y + at],
          [x + width, y + at],
        ])
      )
    return lines.join("")
  }
  // Each line is x + y = c, cut off at the box. The other slant is its mirror.
  const step = gap * Math.SQRT2
  for (let c = step / 2; c < width + height; c += step) {
    const from = Math.max(0, c - height)
    const to = Math.min(width, c)
    const spot = (across: number): Spot => [
      slant === 1 ? x + across : x + width - across,
      y + c - across,
    ]
    lines.push(lineTo([spot(from), spot(to)]))
  }
  return lines.join("")
}

/** About how wide words are, for a layout that is made without a page. Too wide rather than too narrow. */
export const widthOf = (text: string, size: number): number => {
  let units = 0
  for (const letter of text)
    units += /[mwMW@%]/.test(letter)
      ? 0.88
      : /[A-Z0-9$+−–¢]/.test(letter)
        ? 0.64
        : /[iljtfr.,:;'| ()]/.test(letter)
          ? 0.34
          : 0.56
  return units * size
}

/** Words cut off so that they fit. */
export function fitted(text: string, size: number, width: number): string {
  if (widthOf(text, size) <= width) return text
  let cut = text.length - 1
  while (cut > 1 && widthOf(`${text.slice(0, cut)}…`, size) > width) cut--
  return `${text.slice(0, cut).trimEnd()}…`
}
