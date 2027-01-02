/**
 * What happens in a market's order book: how often it changes, how often its best prices do, what trades at a best price
 * that stands, how much of what goes is pulled and not eaten, how long an emptied price takes to fill up again, and large
 * sizes that appear or vanish.
 *
 * They are worked out from the changes that the runner keeps anyway (`BookHistory`), and only when somebody asks. All of
 * them are null while the book is not known, and where they look back across a gap. Those of the best prices, the refills
 * among them, are null while the book is crossed, too. The changes at any price and the large sizes are not.
 */
import { CONTRACT, qtyFromContracts } from "../units"
import { columnOf } from "./registry"
import type { Variable } from "./registry"
import { BOOK_CHOICES } from "./settings"
import type { VariableSettings } from "./settings"
import type { View } from "./view"

const { nearCents, largeTimes } = BOOK_CHOICES
const CENT = 100
const SIDES = [
  // An order that sells eats bids.
  { side: "bid", taker: "no", eats: "sell", traded: "sold_at_best_bid" },
  { side: "ask", taker: "yes", eats: "buy", traded: "bought_at_best_ask" },
] as const

/** Flags are 1 and 0. */
const flag = (is: boolean): number => (is ? 1 : 0)

export function bookChangesOf({
  ageSeconds,
  spansSeconds,
  barReachSeconds,
}: VariableSettings): Variable[] {
  const { book: age } = ageSeconds
  // What is read beside the trades is as old as they are.
  const both = Math.max(age, ageSeconds.trades)
  const base = { version: 1, of: "market", unit: "usual" } as const
  const ofBook = { ...base, inputs: { book: age } } as const
  const reached = `Looks back ${barReachSeconds} s at most`
  const largeOf = (view: View, side: "bid" | "ask") => {
    const usual = view.usual(columnOf({ name: `${side}_volume`, version: 1 }))
    return usual === null
      ? null
      : view.largeChangeAges(age, {
          reach: barReachSeconds,
          side,
          least: Math.max(1, qtyFromContracts(usual * largeTimes)),
          within: nearCents * CENT,
        })
  }

  return [
    ...spansSeconds.flatMap((span): Variable[] => {
      const over = `over the last ${span} s`
      const from = { ago: age + span }
      const fromBoth = {
        book: { ago: both + span },
        trades: { ago: both + span },
      }
      return [
        {
          ...ofBook,
          name: `book_changes_per_s_${span}s`,
          readsFrom: { book: from },
          rawUnit: "changes a second",
          meaning: `Changes of the book at any price, a second ${over}: how busy those are who wait.`,
          raw(view) {
            const count = view.bookChanges(age + span, age)
            return count === null ? null : count / span
          },
        },
        ...SIDES.map(({ side }): Variable => ({
          ...ofBook,
          name: `best_${side}_changes_per_s_${span}s`,
          readsFrom: { book: from },
          rawUnit: "changes a second",
          meaning: `How often the price of the best ${side} became another one, a second ${over}.`,
          raw(view) {
            const count = view.top(age) && view.bestChanges(age + span, age)
            return count && count[side] / span
          },
        })),
        ...SIDES.map(({ side, taker, traded }): Variable => ({
          ...base,
          name: `${traded}_per_s_${span}s`,
          inputs: { book: both, trades: both },
          // The best price of now alone: what it was before does not matter.
          readsFrom: { trades: fromBoth.trades },
          rawUnit: "contracts a second",
          meaning: `Contracts that traded at the price that is the best ${side} now, a second ${over}. Much of it at a price that stands: somebody fills it up again. Null while nobody waits on that side.`,
          raw(view) {
            const best = view.top(both)?.[side]
            const qty =
              best && view.qtyAtPrice(best.price, taker, both + span, both)
            return qty === null || qty === undefined
              ? null
              : qty / CONTRACT / span
          },
        })),
        ...SIDES.map(({ side, eats }): Variable => ({
          ...base,
          name: `${side}_pulled_share_${span}s`,
          inputs: { book: both, trades: both },
          readsFrom: fromBoth,
          rawUnit: "share",
          unit: "itself",
          meaning: `Of the contracts that went from the best ${side} ${over}, the share that was taken away and not eaten by trades: from 0 to 1. Null when none went.`,
          raw(view) {
            const gone = view.topFlow(both + span, both)?.gone[side]
            const eaten = view.orders(both + span, both)?.[eats].qty
            if (!view.top(both) || gone === undefined || eaten === undefined)
              return null
            // A trade and its change of the book can fall on two sides of the span's edge.
            const all = Math.max(gone, eaten)
            return all === 0 ? null : (all - eaten) / all
          },
        })),
      ]
    }),
    {
      ...ofBook,
      name: "seconds_since_best_price_change",
      readsFrom: { book: { ago: age + barReachSeconds } },
      rawUnit: "seconds",
      meaning: `Time since the price of the best bid or of the best ask became another one. ${reached}, and is null without one in that time or since the book came whole.`,
      raw: (view) => view.top(age) && view.bestChangeAge(age, barReachSeconds),
    },
    ...SIDES.flatMap(({ side, taker, eats }): Variable[] => {
      const reach = { ago: both + barReachSeconds }
      const refill = {
        ...base,
        inputs: { book: both, trades: both },
        readsFrom: { book: reach, trades: reach },
      } as const
      const level = `the ${side} that was the best before the newest ${eats} order at three prices or more`
      const without = `${reached}, and is null without such an order and when the book was crossed just before it`
      return [
        {
          ...refill,
          name: `${side}_refill_seconds`,
          rawUnit: "seconds",
          meaning: `How long it took until as many contracts waited again at ${level} as before it. ${without} and while fewer wait.`,
          raw: (view) =>
            view.refill(taker, both, barReachSeconds)?.seconds ?? null,
        },
        {
          ...refill,
          name: `is_${side}_refilled`,
          rawUnit: "1 or 0",
          unit: "itself",
          meaning: `1 once as many contracts waited again at ${level} as before it, 0 until then. ${without}.`,
          raw(view) {
            const found = view.refill(taker, both, barReachSeconds)
            return found && flag(found.seconds !== null)
          },
        },
      ]
    }),
    ...SIDES.flatMap(({ side }) =>
      (
        [
          ["came", "came to"],
          ["went", "went from, pulled or eaten,"],
        ] as const
      ).map(([way, what]): Variable => ({
        ...ofBook,
        name: `seconds_since_large_${side}_${way}_${nearCents}c_${largeTimes}x`,
        readsFrom: { book: { ago: age + barReachSeconds } },
        rawUnit: "seconds",
        meaning: `Time since a large size ${what} one ${side} at most ${nearCents} cents behind the best: in one change ${largeTimes} times the contracts that wait at the best ${side} on average at this hour. One large order and many small ones in one change look alike. ${reached}, and is null without one and without past days.`,
        raw: (view) => largeOf(view, side)?.[way] ?? null,
      }))
    ),
  ]
}
