/** Puts pieces on pages: none splits, and one that may not be the last on its page takes the next along. */
import type { Mark } from "@ktrader/charts/scene"

import type { Piece } from "./piece"

export interface Placed {
  piece: Piece
  /** From the top of the room for the body. */
  y: number
}
export type Filled = Placed[]

const heightOf = (pieces: readonly Piece[]): number =>
  pieces.reduce(
    (sum, { height, gap }, at) => sum + height + (at === 0 ? 0 : gap),
    0
  )

/** With every chart lower. Null when there is none. */
const lowered = (group: readonly Piece[]): Piece[] | null =>
  group.some(({ lower }) => lower)
    ? group.map((piece) =>
        piece.lower
          ? {
              ...piece.lower,
              ...(piece.keep && { keep: true }),
              ...(piece.entry && { entry: piece.entry }),
            }
          : piece
      )
    : null

/** @param room How high the body of a page is. */
export function paginate(pieces: readonly Piece[], room: number): Filled[] {
  const pages: Filled[] = [[]]
  let y = 0
  const place = (piece: Piece): void => {
    const page = pages.at(-1)
    if (page?.length === 0 && piece.repeat) {
      page.push({ piece: piece.repeat, y: 0 })
      y = piece.repeat.height
    }
    const top = y + (page?.length === 0 || piece.repeat ? 0 : piece.gap)
    page?.push({ piece, y: top })
    y = top + piece.height
  }
  const turn = (): void => {
    if (pages.at(-1)?.length === 0) return
    pages.push([])
    y = 0
  }
  for (let at = 0; at < pieces.length;) {
    let end = at
    while (pieces[end]?.keep && end < pieces.length - 1) end++
    let group = pieces.slice(at, end + 1)
    const [first] = group
    if (!first) break
    const before = y === 0 ? 0 : first.gap
    const fits = (some: readonly Piece[]) => y + before + heightOf(some) <= room
    const lower = fits(group) ? null : lowered(group)
    if (lower && fits(lower)) group = lower
    else if (!fits(group)) {
      turn()
      const isLonger = (some: readonly Piece[]) =>
        heightOf(some) + (some[0]?.repeat?.height ?? 0) > room
      // A chart as high as a page goes lower for the heading that it belongs to.
      const shorter = isLonger(group) ? lowered(group) : null
      if (shorter && !isLonger(shorter)) group = shorter
      // What belongs together and is longer than a page goes on by itself, piece by piece.
      if (isLonger(group)) {
        for (const piece of group) {
          if (y > 0 && y + piece.gap + piece.height > room) turn()
          place(piece)
        }
        at = end + 1
        continue
      }
    }
    for (const piece of group) place(piece)
    at = end + 1
  }
  return pages
}

export const marksOf = (page: Filled, left: number, top: number): Mark[] =>
  page.map(({ piece, y }) => ({
    kind: "group",
    by: [left, top + y],
    marks: [...piece.marks],
  }))
