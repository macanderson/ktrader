/** Words in the font of the paper: which signs it has, how wide they are and where a line ends. */
import fontkit from "@pdf-lib/fontkit"

import { REGULAR_TTF, STRONG_TTF } from "../fonts/files"
import type { Run } from "../text"

export const fontBytes = (strong: boolean): Uint8Array =>
  Buffer.from(strong ? STRONG_TTF : REGULAR_TTF, "base64")

interface Face {
  /** How wide a sign is for a letter of size 1. Undefined when the font does not have it. */
  widthOf: (sign: string) => number | undefined
}

function open(strong: boolean): Face {
  const font = fontkit.create(fontBytes(strong))
  const widths = new Map<string, number | undefined>()
  return {
    widthOf: (sign) => {
      if (!widths.has(sign)) {
        const code = sign.codePointAt(0) ?? 0
        widths.set(
          sign,
          font.hasGlyphForCodePoint(code)
            ? font.glyphForCodePoint(code).advanceWidth / font.unitsPerEm
            : undefined
        )
      }
      return widths.get(sign)
    },
  }
}
const faces: { regular?: Face; strong?: Face } = {}
const face = (strong: boolean): Face =>
  strong ? (faces.strong ??= open(true)) : (faces.regular ??= open(false))

/** Signs of ktrader's formats and of writers that the font lacks, and what says the same. */
const SWAPS: Readonly<Record<string, string>> = {
  "\u202f": " ",
  "\u2009": " ",
  "\u200b": "",
  "\ufe0f": "",
  "\u00ad": "",
  "\u2010": "-",
  "\u2011": "-",
  "\u2192": "to",
  "\u2190": "from",
  "\u2264": "<=",
  "\u2265": ">=",
  "\u2248": "about",
  "\u00b5": "u",
  "\t": " ",
  "\n": " ",
}

/** The same words with signs that the font has. What it has nothing for becomes a question mark. */
export const safe = (text: string): string =>
  [...text]
    .map((sign) =>
      face(false).widthOf(sign) === undefined
        ? (SWAPS[sign] ?? (/\p{M}|\p{Cc}/u.test(sign) ? "" : "?"))
        : sign
    )
    .join("")

/** How wide words are. The PDF and the preview set letter beside letter, without kerning. */
export function widthOf(text: string, size: number, strong = false): number {
  const { widthOf: each } = face(strong)
  let width = 0
  for (const sign of safe(text)) width += each(sign) ?? 0
  return width * size
}

/** Words cut off so that they fit. */
export function fitted(
  text: string,
  size: number,
  room: number,
  strong = false
): string {
  if (widthOf(text, size, strong) <= room) return text
  const signs = [...text]
  while (signs.length > 1 && widthOf(`${signs.join("")}…`, size, strong) > room)
    signs.pop()
  return `${signs.join("").trimEnd()}…`
}

/** A word that is wider than the line, in parts that fit. */
function broken(word: string, size: number, room: number, strong: boolean) {
  const parts: string[] = []
  let part = ""
  for (const sign of word) {
    if (part !== "" && widthOf(part + sign, size, strong) > room) {
      parts.push(part)
      part = ""
    }
    part += sign
  }
  return [...parts, part]
}

/** The lines that runs take. Runs of one look that stand beside each other are one again. */
export function wrapRuns(
  runs: readonly Run[],
  size: number,
  room: number
): Run[][] {
  const lines: Run[][] = [[]]
  let used = 0
  const put = (text: string, strong: boolean): void => {
    const line = lines.at(-1)
    const last = line?.at(-1)
    if (last?.strong === strong) last.text += text
    else line?.push({ text, strong })
    used += widthOf(text, size, strong)
  }
  for (const { text, strong } of runs)
    for (const piece of safe(text).split(/(\s+)/)) {
      if (piece === "") continue
      if (/^\s+$/.test(piece)) {
        if (used > 0) put(" ", strong)
        continue
      }
      if (used > 0 && used + widthOf(piece, size, strong) > room + 0.01) {
        lines.push([])
        used = 0
      }
      const parts =
        widthOf(piece, size, strong) > room
          ? broken(piece, size, room, strong)
          : [piece]
      parts.forEach((part, at) => {
        if (at > 0) {
          lines.push([])
          used = 0
        }
        put(part, strong)
      })
    }
  // A line that a space ends would stand off the edge of a column of numbers.
  return lines.map((line) =>
    line
      .map((run, at) =>
        at === line.length - 1 ? { ...run, text: run.text.trimEnd() } : run
      )
      .filter(({ text }) => text !== "")
  )
}

export const wrap = (
  text: string,
  size: number,
  room: number,
  strong = false
): string[] =>
  wrapRuns([{ text, strong }], size, room).map((line) =>
    line.map((run) => run.text).join("")
  )

/** As few lines as `wrap` takes, and all about as long: a title does not leave one word alone. */
export function evenly(
  text: string,
  size: number,
  room: number,
  strong = false
): string[] {
  let lines = wrap(text, size, room, strong)
  const { length } = lines
  for (let less = room - size; less > room / 2; less -= size / 2) {
    const next = wrap(text, size, less, strong)
    if (next.length > length) break
    lines = next
  }
  return lines
}
