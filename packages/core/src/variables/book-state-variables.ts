/**
 * The shape of a market's order book at one second, behind the best prices: what waits at each deeper level, how many
 * levels there are, how far apart, how fast the book gets deeper, its largest level, what many contracts cost at once,
 * and whether the book can be believed.
 *
 * A level is a price at which somebody waits. Kalshi sends the contracts of a level and not its orders, so one large
 * order and many small ones look alike. All but the flags are null while the book is not known or crossed.
 */
import { CONTRACT, qtyFromContracts } from "../units"
import type { Qty } from "../units"
import type { BookLevel } from "../market"
import type { Variable } from "./registry"
import { BOOK_CHOICES } from "./settings"
import type { VariableSettings } from "./settings"

const PRICE = "1/10,000 dollar"
const CENT = 100
const { deeperLevels, nearCents, orderContracts } = BOOK_CHOICES
const SIDES = ["bid", "ask"] as const

const flag = (is: boolean | null): number | null =>
  is === null ? null : is ? 1 : 0

/** One side of the book, the best price first. */
type Side = readonly BookLevel[]

const behindBest = (side: Side, price: number): number =>
  Math.abs(price - (side[0]?.price ?? price))

/** The levels that are close enough to the best price to matter. */
const nearOf = (side: Side): Side =>
  side.filter(({ price }) => behindBest(side, price) <= nearCents * CENT)

/** From each level to the next one behind it. */
const gapsOf = (side: Side): number[] =>
  side
    .slice(1)
    .map(({ price }, i) => Math.abs(price - (side[i]?.price ?? price)))

/** The largest level. Of two that are equal the one nearer to the best price. */
const largestOf = (side: Side): BookLevel | null =>
  side.reduce<BookLevel | null>(
    (most, one) => (most === null || one.qty > most.qty ? one : most),
    null
  )

/**
 * How many contracts each cent behind the best price brings: the straight line that lies nearest to what waits up to each
 * level (least squares). Null with fewer than two levels.
 */
function slopeOf(side: Side): number | null {
  if (side.length < 2) return null
  let sum = 0
  const points = side.map(({ price, qty }) => ({
    cents: behindBest(side, price) / CENT,
    contracts: (sum += qty) / CONTRACT,
  }))
  const mean = (read: (point: (typeof points)[number]) => number) =>
    points.reduce((all, one) => all + read(one), 0) / points.length
  const cents = mean((one) => one.cents)
  const contracts = mean((one) => one.contracts)
  return (
    mean((one) => (one.cents - cents) * (one.contracts - contracts)) /
    mean((one) => (one.cents - cents) ** 2)
  )
}

/** The average price of so many contracts at once. Null when fewer wait. */
function averagePrice(side: Side, qty: Qty): number | null {
  let [left, paid] = [qty, 0]
  for (const level of side) {
    const part = Math.min(left, level.qty)
    paid += part * level.price
    left -= part
    if (left === 0) return paid / qty
  }
  return null
}

export function bookStateOf({
  ageSeconds,
  barReachSeconds,
}: VariableSettings): Variable[] {
  const { book: age } = ageSeconds
  const base = { version: 1, of: "market", inputs: { book: age } } as const
  const near = `at most ${nearCents} cents behind the best`

  const ofSide = (
    side: (typeof SIDES)[number],
    name: string,
    rawUnit: string,
    meaning: string,
    read: (levels: Side) => number | null
  ): Variable => ({
    ...base,
    name: `${side}_${name}`,
    rawUnit,
    unit: "usual",
    meaning,
    raw(view) {
      const ladder = view.ladder(age)
      return ladder && read(ladder[side])
    },
  })

  const sides = SIDES.flatMap((side): Variable[] => [
    ...deeperLevels.map((level) =>
      ofSide(
        side,
        `volume_level_${level}`,
        "contracts",
        `Contracts that wait at the ${level}. best ${side}: 1 is the best one. 0 when there are fewer levels.`,
        (levels) => (levels[level - 1]?.qty ?? 0) / CONTRACT
      )
    ),
    ofSide(
      side,
      "levels",
      "levels",
      `At how many prices ${side}s wait, in the whole book.`,
      (levels) => levels.length
    ),
    ofSide(
      side,
      "gap_behind_best",
      PRICE,
      `From the best ${side} to the next one behind it: how far the price jumps when the best is gone. Null without a next one.`,
      (levels) => gapsOf(levels.slice(0, 2))[0] ?? null
    ),
    ofSide(
      side,
      `widest_gap_${nearCents}c`,
      PRICE,
      `The widest gap between two neighbours of the ${side}s ${near}. Null with fewer than two.`,
      (levels) => {
        const gaps = gapsOf(nearOf(levels))
        return gaps.length === 0 ? null : Math.max(...gaps)
      }
    ),
    ofSide(
      side,
      `slope_${nearCents}c`,
      "contracts a cent",
      `How many more contracts wait with each cent further from the best ${side}: the slope of the depth over the levels ${near}. Low is a thin book. Null with fewer than two.`,
      (levels) => slopeOf(nearOf(levels))
    ),
    ofSide(
      side,
      `largest_volume_${nearCents}c`,
      "contracts",
      `Contracts at the largest level of the ${side}s ${near}. Null without one.`,
      (levels) => {
        const largest = largestOf(nearOf(levels))
        return largest && largest.qty / CONTRACT
      }
    ),
    ofSide(
      side,
      `largest_distance_${nearCents}c`,
      PRICE,
      `How far that level is behind the best ${side}: 0 when it is the best. Of two that are equal the nearer one. Null without one.`,
      (levels) => {
        const largest = largestOf(nearOf(levels))
        return largest && behindBest(levels, largest.price)
      }
    ),
  ])

  const atOnce = orderContracts.flatMap((contracts) =>
    (
      [
        [
          "buy",
          "ask",
          `bought at once from the asks that wait. Who gets out of ${contracts} contracts of NO pays it, too`,
        ],
        [
          "sell",
          "bid",
          `sold at once to the bids that wait: what who holds them gets out. $1 less this is the price of NO`,
        ],
      ] as const
    ).map(([way, side, what]): Variable => ({
      ...base,
      name: `${way}_price_${contracts}`,
      rawUnit: PRICE,
      unit: "itself",
      meaning: `The average YES price of ${contracts} contracts ${what}. Before fees. Null when fewer wait.`,
      raw(view) {
        const ladder = view.ladder(age)
        return ladder && averagePrice(ladder[side], qtyFromContracts(contracts))
      },
    }))
  )

  return [
    ...sides,
    ...atOnce,
    {
      ...base,
      name: "is_book_whole",
      rawUnit: "1 or 0",
      unit: "itself",
      meaning:
        "1 while every change since the last whole book was heard, 0 after one was missed, until the book comes whole again. At 0 every other variable of the book is null. Null before the first whole book that a reader hears.",
      raw: (view) => flag(view.isBookWhole(age)),
    },
    {
      ...base,
      name: "is_book_crossed",
      rawUnit: "1 or 0",
      unit: "itself",
      meaning:
        "1 while the best bid is at or above the best ask, otherwise 0: a fault. One of the two has gone and its change is on the way, or something is wrong. Null while the book is not known.",
      raw: (view) => flag(view.isCrossed(age)),
    },
    {
      ...base,
      name: "book_age",
      readsFrom: { book: { ago: age + barReachSeconds } },
      rawUnit: "seconds",
      unit: "usual",
      meaning: `Time since the newest change of the book, at any price. Looks back ${barReachSeconds} s at most, and is null without one in that time or since the book came whole.`,
      raw: (view) => view.bookChangeAge(age, barReachSeconds),
    },
  ]
}
