/** Which lines are followed when there are more contracts than the scanner may watch. */
import type { ScanLine } from "./rules/lines"

export interface Limits {
  /** Order books in all. */
  books: number
  /** Of them for lines that are only a guess. They come after everything whose rules were read. */
  guesses: number
}

export interface Choice {
  lines: ScanLine[]
  books: number
  /** Contracts on lines that did not fit. */
  overLimit: number
}

/**
 * The most traded lines first, whole lines only. A line that is too long for what is left is
 * passed over, so that shorter ones behind it still get their place.
 */
export function chooseLines(
  lines: readonly ScanLine[],
  { books, guesses }: Limits
): Choice {
  const isGuess = ({ line }: ScanLine): boolean =>
    line.rules.inside.certainty === "unconfirmed"
  const chosen: ScanLine[] = []
  const watched = new Set<string>()
  const left = new Set<string>()
  const add = (some: readonly ScanLine[], most: number): void => {
    for (const one of some) {
      const more = one.line.contracts
        .map(({ ticker }) => ticker)
        .filter((ticker) => !watched.has(ticker))
      if (watched.size + more.length > most) {
        for (const ticker of more) left.add(ticker)
        continue
      }
      for (const ticker of more) watched.add(ticker)
      chosen.push(one)
    }
  }
  const byVolume = [...lines].sort((a, b) => b.volume - a.volume)
  add(
    byVolume.filter((one) => !isGuess(one)),
    books
  )
  add(byVolume.filter(isGuess), Math.min(books, watched.size + guesses))
  return {
    lines: chosen,
    books: watched.size,
    overLimit: [...left].filter((ticker) => !watched.has(ticker)).length,
  }
}
