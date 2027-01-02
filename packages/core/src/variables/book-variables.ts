/**
 * More about a market's order book than the spread and the size at the best prices (`registry.ts`): its own price, in
 * cents and as log-odds, which side waits with more, how deep it is, and which way orders that come and go push it.
 *
 * All of them are null while the book is not known: before it came whole, after a gap until it comes whole again, and for
 * the moment in which the best bid is not below the best ask: one of the two has gone, and its change is on the way.
 */
import { logit } from "../learning/odds"
import { CONTRACT, PRICE_ONE } from "../units"
import type { Top } from "./history"
import { stepsBetween } from "./minute-variables"
import type { Variable } from "./registry"
import type { VariableSettings } from "./settings"

const PRICE = "1/10,000 dollar"
const CENT = 100
/** How far behind the best price of its side an order still counts as depth, in cents. A choice, and not measured. */
const DEPTH_CENTS = [1, 2, 5, 10] as const

/** The best level of both sides. Null while one is empty. */
const bothOf = ({ bid, ask }: Top) => (bid && ask ? { bid, ask } : null)
type Both = NonNullable<ReturnType<typeof bothOf>>

const middleOf = ({ bid, ask }: Both): number => (bid.price + ask.price) / 2

/** Bids less asks as a share of both, from -1 to 1. Null when nobody waits on either side. */
const leanOf = (bid: number, ask: number): number | null =>
  bid + ask === 0 ? null : (bid - ask) / (bid + ask)

export function moreBookOf({
  ageSeconds,
  spansSeconds,
}: VariableSettings): Variable[] {
  const { book: age, facts: factsAge } = ageSeconds
  const base = { version: 1, of: "market", inputs: { book: age } } as const

  /** Of both best prices, in a unit that means the same on every contract. */
  const ofBoth = (
    name: string,
    rawUnit: string,
    meaning: string,
    read: (both: Both) => number
  ): Variable => ({
    ...base,
    name,
    rawUnit,
    unit: "itself",
    meaning: `${meaning} Null while a side is empty.`,
    raw(view) {
      const top = view.top(age)
      const both = top && bothOf(top)
      return both && read(both)
    },
  })

  return [
    ofBoth(
      "book_middle",
      PRICE,
      "Halfway between the best bid and the best ask.",
      middleOf
    ),
    ofBoth(
      "book_log_odds",
      "log-odds",
      "The same as log-odds: a cent near 0 or 100 counts for more than one at 50.",
      (both) => logit(middleOf(both) / PRICE_ONE)
    ),
    ofBoth(
      "microprice",
      PRICE,
      "Between the best bid and the best ask, the nearer to one the more contracts wait at the other: where the price goes when the smaller side is used up first.",
      ({ bid, ask }) =>
        (bid.price * ask.qty + ask.price * bid.qty) / (bid.qty + ask.qty)
    ),
    {
      ...base,
      name: "top_imbalance",
      rawUnit: "share",
      unit: "itself",
      meaning:
        "Contracts at the best bid less those at the best ask, as a share of both: from -1 to 1, which is a side that is empty. Null when both are.",
      raw(view) {
        const top = view.top(age)
        return top && leanOf(top.bid?.qty ?? 0, top.ask?.qty ?? 0)
      },
    },
    ...DEPTH_CENTS.flatMap((cents): Variable[] => {
      const where = `at most ${cents} ${cents === 1 ? "cent" : "cents"} behind the best`
      return [
        ...(["bid", "ask"] as const).map((side): Variable => ({
          ...base,
          name: `${side}_depth_${cents}c`,
          rawUnit: "contracts",
          unit: "usual",
          meaning: `Contracts that wait ${where} ${side}, those at the best ${side} among them.`,
          raw(view) {
            const depth = view.depth(age, cents * CENT)
            return depth && depth[side] / CONTRACT
          },
        })),
        {
          ...base,
          name: `depth_imbalance_${cents}c`,
          rawUnit: "share",
          unit: "itself",
          meaning: `Contracts of bids less those of asks, each ${where} price of its side, as a share of both: from -1 to 1. Null when both sides are empty.`,
          raw(view) {
            const depth = view.depth(age, cents * CENT)
            return depth && leanOf(depth.bid, depth.ask)
          },
        },
      ]
    }),
    ...spansSeconds.map((span): Variable => ({
      ...base,
      name: `order_flow_imbalance_per_s_${span}s`,
      readsFrom: { book: { ago: age + span } },
      rawUnit: "contracts a second",
      unit: "usual",
      // A better price brings all that waits there and a best price that goes takes all of it, so these sums are the
      // order flow imbalance of Cont, Kukanov and Stoikov (2014).
      meaning: `Order flow imbalance over the last ${span} s, in contracts a second: what came to the best bid and what went from the best ask, less what went from the best bid and what came to the best ask. What trades ate went, too. Above zero pushes the price up. Null while the best bid is not below the best ask.`,
      raw(view) {
        const flow = view.topFlow(age + span, age)
        // While the book is crossed a half of what happened is missing. Once it is not, both halves are in the sums.
        if (!flow || !view.top(age)) return null
        const { came, gone } = flow
        const pushed = came.bid - gone.bid - (came.ask - gone.ask)
        return pushed / CONTRACT / span
      },
    })),
    // Which prices the contract can have is a part of its facts.
    ...(factsAge === undefined
      ? []
      : [
          {
            ...base,
            name: "spread_steps",
            inputs: { book: age, facts: factsAge },
            rawUnit: "steps",
            unit: "itself",
            meaning:
              "How many steps of price the best ask is above the best bid. 1: no order fits between them. Null while a side is empty.",
            raw(view) {
              const [top, facts] = [view.top(age), view.facts(factsAge)]
              const both = top && bothOf(top)
              return both && facts
                ? stepsBetween(both.bid.price, both.ask.price, facts.bands)
                : null
            },
          } satisfies Variable,
        ]),
  ]
}
