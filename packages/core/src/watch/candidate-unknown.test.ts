import { describe, expect, it } from "vitest"

import {
  type CandidateFind,
  ideasFoundBefore,
  type IsRepeat,
} from "./candidate-judge"
import { ideasFoundRange } from "./candidate-unknown"

/** Every order in which these can earn their places. */
const ordersOf = (places: readonly number[]): number[][] =>
  places.length === 0
    ? [[]]
    : places.flatMap((place) =>
        ordersOf(places.filter((one) => one !== place)).map((rest) => [
          place,
          ...rest,
        ])
      )
const subsetsOf = (places: readonly number[]): number[][] =>
  places.reduce<number[][]>(
    (sets, place) => [...sets, ...sets.map((set) => [...set, place])],
    [[]]
  )
/** The finds of this order, each marked as the judge marks it. */
const findsIn = (
  order: readonly number[],
  isRepeat: IsRepeat
): CandidateFind[] =>
  order.reduce<CandidateFind[]>(
    (finds, place) => [
      ...finds,
      { place, isNew: ideasFoundBefore(place, finds, isRepeat).isNew },
    ],
    []
  )

const never: IsRepeat = () => false
/** Repeats as pairs, in whichever order they are asked. */
const pairs =
  (...repeats: readonly (readonly [number, number])[]): IsRepeat =>
  (one, other) =>
    repeats.some(
      ([a, b]) => (a === one && b === other) || (a === other && b === one)
    )

describe("ideasFoundRange", () => {
  it("is what is known when nobody is unknown", () => {
    const known = [
      { place: 1, isNew: true },
      { place: 2, isNew: false },
      { place: 3, isNew: true },
    ]
    expect(ideasFoundRange(9, known, [], never)).toEqual({ least: 2, most: 2 })
    // It repeats the third.
    expect(ideasFoundRange(9, known, [], pairs([9, 3]))).toEqual({
      ...{ least: 1, most: 1 },
    })
  })

  it("leaves room for each idea among the unknown ones, and for a copy of one only once", () => {
    const known = [{ place: 1, isNew: true }]
    expect(ideasFoundRange(9, known, [4, 5], never)).toEqual({
      ...{ least: 1, most: 3 },
    })
    expect(ideasFoundRange(9, known, [4, 5], pairs([4, 5]))).toEqual({
      ...{ least: 1, most: 2 },
    })
  })

  it("leaves no room when the only unknown one is the candidate's own idea", () => {
    expect(ideasFoundRange(9, [], [4], pairs([9, 4]))).toEqual({
      ...{ least: 0, most: 0 },
    })
  })

  it("holds what the judge finds, whoever of the unknown ones was found and when", () => {
    // Five others: every way in which the ten pairs of them can repeat each other, and the
    // candidate repeats some of them. Nothing here is left to chance.
    const others = [1, 2, 3, 4, 5]
    const couples = others.flatMap((one) =>
      others
        .filter((other) => other > one)
        .map((other) => [one, other] as const)
    )
    let tried = 0
    for (let shape = 0; shape < 2 ** couples.length; shape += 7) {
      const among = couples.filter((_, at) => (shape >> at) & 1)
      const own = others.filter((place) => ((shape * 5) >> place) & 1)
      const isRepeat = pairs(
        ...among,
        ...own.map((place) => [9, place] as const)
      )
      const unknown = others.slice((shape % 3) + 1)
      const knownOrder = others.filter((place) => !unknown.includes(place))
      const worlds = subsetsOf(unknown).flatMap((found) =>
        ordersOf([...knownOrder, ...found])
          // The known ones earned their places in an order that everybody knows.
          .filter(
            (order) =>
              order.filter((place) => knownOrder.includes(place)).join() ===
              knownOrder.join()
          )
          .map((order) => findsIn(order, isRepeat))
      )
      const counts = worlds.map(
        (finds) => ideasFoundBefore(9, finds, isRepeat).found
      )
      // Whichever world it is in, somebody who sees only the known ones gets a range that holds them all.
      for (const finds of worlds) {
        const known = finds.filter(({ place }) => knownOrder.includes(place))
        const { least, most } = ideasFoundRange(9, known, unknown, isRepeat)
        tried++
        if (least > Math.min(...counts) || most < Math.max(...counts))
          expect({ shape, known, least, most }).toEqual(counts)
      }
    }
    expect(tried).toBeGreaterThan(1_000)
  })
})
