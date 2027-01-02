/**
 * Every version that was published before rules had a pace of their own (`Rule.pace`), looked at
 * four times a second over made-up windows as the bot looks. Its orders, cancels and state are
 * boiled down to a hash. The hashes were written down by the code of before the pace, so equal
 * ones say that these versions decide as they did, between their turns as well.
 *
 * `strategy/catalog.test.ts` pins how each acts at single moments. Neither list ever changes.
 */
import { describe, expect, it } from "vitest"

import type { MarketView } from "../engine"
import type { Order } from "../orders"
import { flatPosition } from "../risk/account"
import { hashOf } from "../rules/hash"
import { STRATEGY_VERSIONS } from "../strategy/catalog"
import { createRandom } from "../testing/random"
import { CONTRACT } from "../units"
import { NEW_RULE_STATE, stepRule } from "./rule-engine"
import { CLOSE, market, OPEN, orderWith, viewWith } from "./testing"

const LOOK_MS = 250
/** Where the price of a window begins, and how far it goes at each look beside its noise. */
const WINDOWS = [
  [5_000, 0],
  [9_850, 0],
  [9_860, -1.5],
  [2_600, -1],
  [7_600, 0.4],
  [900, 0.2],
  [6_400, -1],
  [3_300, 1],
] as const

/** Everything that a rule decides over some windows, with a simple exchange that fills what crosses. */
function decisionsOf(rule: (typeof STRATEGY_VERSIONS)[number]["rule"]) {
  const said: unknown[] = []
  for (const [n, [from, drift]] of WINDOWS.entries()) {
    const random = createRandom(1_000 + n)
    let state = NEW_RULE_STATE
    let orders: Order[] = []
    let position = flatPosition("TEST-1")
    let mid: number = from
    let index = 50_000
    for (let ts = OPEN; ts < CLOSE; ts += LOOK_MS) {
      const noise = (random.uniform() - 0.5) * 90
      mid = Math.min(9_940, Math.max(60, mid + drift + noise))
      index += (random.uniform() - 0.5) * 12
      const tick = mid > 9_000 || mid < 1_000 ? 10 : 100
      const bid = Math.max(tick, Math.round((mid - tick / 2) / tick) * tick)
      const ask = bid + tick
      const fills = orders.filter(
        ({ book, price, status }) =>
          status === "resting" && (book === "bid" ? price >= ask : price <= bid)
      )
      for (const { book, price, qty } of fills) {
        const sign = book === "bid" ? 1 : -1
        const before = position.qty
        const after = before + sign * qty
        const adds = before === 0 || before > 0 === sign > 0
        const paid = sign > 0 ? price : 10_000 - price
        position = {
          ...position,
          qty: after,
          cost: adds
            ? position.cost + paid * qty
            : after === 0
              ? 0
              : position.cost,
          realized: adds ? position.realized : position.realized + 1,
        }
      }
      orders = orders.filter(
        (one) =>
          !fills.includes(one) &&
          one.status !== "canceled" &&
          (one.expiresTs === null || one.expiresTs > ts)
      )
      const view: MarketView = viewWith({
        ts,
        spec: market({
          kind: rule.market === "ladder" ? "above" : rule.market,
          capStrike: rule.market === "range" ? 50_100 : null,
        }),
        ...{ bid, ask, bidQty: 50 * CONTRACT, askQty: 50 * CONTRACT },
        model: Math.min(0.999, mid / 10_000 + (random.uniform() - 0.4) * 0.06),
        blended: Math.min(
          0.999,
          mid / 10_000 + (random.uniform() - 0.4) * 0.05
        ),
        lastWindowSd: n - 4,
        past: {
          mid: (ago) => mid + (random.uniform() - 0.5) * ago * 40,
          index: (ago) =>
            index + (ago === 0 ? 0 : (random.uniform() - 0.5) * 90),
          bigNet: () => (random.uniform() - 0.5) * 2e10,
        },
        position,
        orders,
      })
      const step = stepRule(rule, state, view)
      if (step.intents.length > 0 || step.state !== state)
        said.push([ts, step.intents, step.state])
      state = step.state
      for (const intent of step.intents)
        if (intent.kind === "place")
          orders = [
            ...orders,
            orderWith({
              ...intent.request,
              clientId: `o-${ts}-${orders.length}`,
              ...{ status: "resting", createdTs: ts, updatedTs: ts },
            }),
          ]
        else
          orders = orders.map((one) =>
            one.clientId === intent.clientId
              ? { ...one, status: "canceled" as const }
              : one
          )
    }
  }
  return said
}

const PINS: [id: string, looks: number, hash: string][] = [
  ["learned-odds@1", 31, "04abde0e1d8b9d"],
  ["learned-odds@2", 124, "1566ee9cfa7157"],
  ["learned-odds@3", 120, "163b5b8263fa28"],
  ["learned-odds@4", 120, "1b1b518456b01f"],
  ["learned-odds@5", 120, "0950726b1bee75"],
  ["learned-odds@6", 123, "1dc1d23a36a223"],
  ["learned-odds@7", 120, "0be21e87e0beca"],
  ["learned-odds@8", 120, "0df8a235a8e340"],
  ["learned-odds@9", 125, "0a6fa43602eacd"],
  ["learned-odds@10", 120, "0950726b1bee75"],
  ["learned-odds@11", 123, "1dc1d23a36a223"],
  ["learned-odds@12", 123, "14f992cc35c1b5"],
  ["learned-odds@13", 122, "049f98b2cc93e5"],
  // What version 12 decides: the bot waits before the rule sees its prices, and the rule decides the same.
  ["learned-odds@14", 123, "14f992cc35c1b5"],
  ["patient-favorite@1", 14, "1f3921c74f19fc"],
  ["late-favorite@1", 20, "0240db4f92c818"],
  ["first-to-30@1", 16, "1257b7caece510"],
  ["snap-back@1", 63, "186f22972b9499"],
  ["follow-bitcoin@1", 73, "1ccff7edd3ec4a"],
  ["after-a-big-window@1", 6, "04a8d6aa803821"],
  ["big-orders@1", 67, "14e00e0b2bab59"],
  ["both-sides@1", 133, "1b25d2d51ed483"],
  ["early-dip@1", 11, "1a989edf80bfc1"],
  ["early-drop@1", 0, "1bc27f5a56d1e7"],
  ["long-shot@1", 10, "05963b032cbc09"],
  ["hourly-learned-odds@1", 43, "1ede0c9828e9b1"],
  ["above-98@1", 90, "1ab22b52afcd61"],
  ["above-98@2", 94, "13c966c232990e"],
  ["above-98@3", 95, "16e0a701ee45e3"],
  ["ladder-above-98@1", 90, "1ab22b52afcd61"],
]

describe("a published version at every look of the bot", () => {
  it("decides what it decided before rules had a pace", () => {
    const published = STRATEGY_VERSIONS.filter(({ rule }) => !("pace" in rule))
    const made = published.map(({ id, rule }) => {
      const said = decisionsOf(rule)
      return [id, said.length, hashOf(said)]
    })
    expect(made).toEqual(PINS)
  })
})
