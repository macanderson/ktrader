import { describe, expect, it } from "vitest"

import { chooseLines } from "./choose"
import { linesFrom } from "./rules/lines"
import { etherLevels, event, game, market } from "./testing"

const guess = (volume: number) =>
  event(
    `KXNEW${String(volume)}-27`,
    "NEW",
    [1, 2].map((level) =>
      market(
        `KXNEW${String(volume)}-27-${String(level)}`,
        `If it is above ${String(level)}, then it is Yes.`,
        { type: "greater", floor: level },
        { volume }
      )
    )
  )

describe("the lines that are followed", () => {
  const { lines } = linesFrom([
    etherLevels([1_000, 2_000, 3_000]),
    game(),
    guess(900),
    guess(500),
  ])

  it("are those whose rules were read, before any guess", () => {
    const { books, lines: chosen } = chooseLines(lines, {
      books: 5,
      guesses: 5,
    })
    expect(books).toBe(5)
    expect(chosen.map(({ line }) => line.rules.family)).toEqual([
      "crypto-average",
      "game-winner",
    ])
  })

  it("hold at most so many guesses, the most traded first", () => {
    const choice = chooseLines(lines, { books: 100, guesses: 2 })
    expect(choice.lines.at(-1)?.line.rules.family).toBe("guess KXNEW900")
    expect(choice).toMatchObject({ books: 7, overLimit: 2 })
  })

  it("are whole, so a long one gives way to a shorter one behind it", () => {
    const choice = chooseLines(lines, { books: 2, guesses: 0 })
    expect(choice.lines.map(({ line }) => line.rules.family)).toEqual([
      "game-winner",
    ])
    expect(choice.overLimit).toBe(7)
  })
})
