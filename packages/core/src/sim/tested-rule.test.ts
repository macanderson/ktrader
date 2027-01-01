/**
 * The purchases of the catalog's rules for the 15-minute window, minute by minute, held
 * against the tested rule in the plain words of its study (`research/study/adaptive.py`).
 *
 * A rule that wins in the study earns less in the app when the app buys less often, and no
 * result shows that. So a filter, a pause, or a rounding that costs purchases has to be named
 * here. The odds and the trust have such a check of their own (`pricing/fair-value.test.ts`,
 * `pricing/volatility.test.ts`, `learning/trust.test.ts`), and so does the bot
 * (`apps/bot/src/parity.test.ts`).
 */
import { describe, expect, it } from "vitest"

import type { MarketBars } from "../backtest"
import { PARTS } from "../learning/trust"
import type { Trust } from "../learning/trust"
import { marketsWith, numbersOf } from "../pricing/nightly"
import { STANDARD_FEES } from "../risk/account"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { findVersion } from "../strategy/catalog"
import { bitcoinDays } from "../testing/bitcoin-days"
import { FINE_TAILS } from "../ticks"
import { startReplay } from "./replay"

const MINUTE = 60_000
const TRUST: Trust = [0.7, 0.5, 0.8, 0.4, 0.6].map((share) => ({
  share,
  error: 0.05,
}))
/** Made-up windows. In every seventh minute the offer lies 2 cents higher, so that some gaps are too wide for the app. */
const WINDOWS = bitcoinDays({ seed: 11, days: 30 })
  .flatMap(({ windows }) => windows)
  .map((bars, at): MarketBars => {
    const isWide = (_: number, i: number): boolean => (at + i) % 7 === 0
    // Never below what it was: an offer under the bid is no book.
    const ask = bars.ask.map((price, i) =>
      isWide(price, i) && price > 0
        ? Math.max(price, Math.min(9_900, price + 200))
        : price
    )
    return { ...bars, ask }
  })

/** "<open> <minute> <side>". */
type Purchase = string

const ruleOf = (id: string): Rule => {
  const version = findVersion(id)
  if (!version) throw new Error(`There is no ${id}.`)
  return version.rule
}

/** What the rule buys in the app's replay of these windows. */
function bought(
  rule: Rule,
  windows: readonly MarketBars[],
  isQuiet: (ts: number) => boolean = () => false
): Purchase[] {
  return windows.flatMap((bars) => {
    const sent = new Map<string, Purchase>()
    const steps = startReplay(bars, {
      rule,
      delayMs: BOT_REACTION.delayMs,
      fees: STANDARD_FEES,
      bands: FINE_TAILS,
      trust: TRUST,
      isQuiet,
      fit: ({ clientId, book, qty }, ts) => {
        const minute = Math.floor((ts - bars.openTs) / MINUTE)
        const side = book === "bid" ? "yes" : "no"
        sent.set(clientId, `${bars.openTs} ${minute} ${side}`)
        return qty
      },
    })
    while (steps.nextTs() !== null) steps.step()
    return steps.traded().map((clientId) => sent.get(clientId) ?? "unknown")
  })
}

interface Tested {
  /** The least that the side costs, in cents. */
  from: number
  /** What has to be left after the fee, in cents, and from where on it is too much. */
  least: number
  below?: number
  /** The widest gap between bid and offer, in cents. The study has no such bar. */
  gap?: number
}

/**
 * The rule as the study says it: at the end of minutes 1 to 13, with the bid and the offer
 * between 2 and 98 cents, the odds go from the middle of the two towards our own, as far as
 * those are trusted in that part of the window. The difference in log-odds is cut off at 2.
 * One contract of the side that is then worth more than it costs with the fee of
 * 0.07 x P x (1 - P).
 */
function tested(
  windows: readonly MarketBars[],
  { from, least, below = Infinity, gap = Infinity }: Tested
): Purchase[] {
  const logOdds = (p: number): number => Math.log(p / (1 - p))
  return windows.flatMap(({ openTs, bid, ask, odds }) =>
    Array.from({ length: 13 }, (_, i) => i + 1).flatMap((minute) => {
      const [b = 0, a = 0, own = 0] = [bid, ask, odds].map(
        (column) => (column[minute - 1] ?? 0) / 10_000
      )
      if (!(b >= 0.02 && a <= 0.98 && a > b && own > 0)) return []
      if (a - b > gap / 100 + 1e-9) return []
      const part = PARTS.findIndex(([, last]) => minute <= last)
      const middle = logOdds((a + b) / 2)
      const apart = Math.max(-2, Math.min(2, logOdds(own) - middle))
      const up = 1 / (1 + Math.exp(-middle - (TRUST[part]?.share ?? 0) * apart))
      const left = (worth: number, price: number): number =>
        100 * (worth - price - 0.07 * price * (1 - price))
      const sides = [
        { side: "yes", price: a, cents: left(up, a) },
        { side: "no", price: 1 - b, cents: left(1 - up, 1 - b) },
      ].sort((one, other) => other.cents - one.cents)
      const [best] = sides
      const isBought =
        best !== undefined &&
        best.cents >= least &&
        best.cents < below &&
        best.price >= from / 100 - 1e-9
      return isBought ? [`${openTs} ${minute} ${best.side}`] : []
    })
  )
}

/**
 * The favorites above 98 cents as their study says them: at the end of minutes 1 to 14, our own
 * odds as they are, the side that costs 98.1 to 99.8 cents and is worth at least a quarter of a
 * cent more than it costs with the fee. The first such minute of a window, and no other.
 */
const testedAbove98 = (windows: readonly MarketBars[]): Purchase[] =>
  windows.flatMap(({ openTs, bid, ask, odds }) =>
    Array.from({ length: 14 }, (_, i) => i + 1)
      .flatMap((minute) => {
        const [b = 0, a = 0, own = 0] = [bid, ask, odds].map(
          (column) => (column[minute - 1] ?? 0) / 10_000
        )
        const sides = [
          { side: "yes", price: a, worth: own },
          { side: "no", price: 1 - b, worth: 1 - own },
        ]
        return sides
          .filter(
            ({ price, worth }) =>
              price >= 0.981 - 1e-9 &&
              price <= 0.998 + 1e-9 &&
              100 * (worth - price - 0.07 * price * (1 - price)) >= 0.25
          )
          .map(({ side }) => `${openTs} ${minute} ${side}`)
      })
      .slice(0, 1)
  )

describe("the purchases of the tested rule", () => {
  it.each<[string, Tested]>([
    ["learned-odds@5", { from: 70, least: 1 }],
    ["learned-odds@10", { from: 70, least: 1 }],
    ["learned-odds@11", { from: 70, least: 1 }],
    ["learned-odds@12", { from: 70, least: 1 }],
    ["learned-odds@13", { from: 70, least: 0.5, below: 1 }],
  ])(
    "are all bought by %s, but for a gap of more than 3 cents, and nothing else is",
    (id, words) => {
      const rule = ruleOf(id)
      const windows = marketsWith(numbersOf(rule), WINDOWS)
      const purchases = bought(rule, windows)
      expect(purchases).toEqual(tested(windows, { ...words, gap: 3 }))
      expect(purchases.length).toBeGreaterThan(200)
      expect(tested(windows, words).length).toBeGreaterThan(purchases.length)
      // In several minutes of one window, and on both sides.
      expect(new Set(purchases.map((one) => one.split(" ")[1])).size).toBe(13)
      expect(new Set(purchases.map((one) => one.split(" ")[2])).size).toBe(2)
      expect(
        new Set(purchases.map((one) => one.split(" ")[0])).size
      ).toBeLessThan(purchases.length)
    }
  )

  it("are all bought by learned-odds@2 too, which adds only what costs 2 cents or more while the bid or the offer is outside 2 to 98", () => {
    const all = bought(ruleOf("learned-odds@2"), WINDOWS)
    const wanted = tested(WINDOWS, { from: 2, least: 1, gap: 3 })
    const [has, asked] = [new Set(all), new Set(wanted)]
    expect(wanted.filter((one) => !has.has(one))).toEqual([])
    const more = all.filter((one) => !asked.has(one))
    const byOpen = new Map(WINDOWS.map((bars) => [bars.openTs, bars]))
    for (const one of more) {
      const [open = 0, minute = 0] = one.split(" ").map(Number)
      const bars = byOpen.get(open)
      const [bid = 0, ask = 0] = [bars?.bid, bars?.ask].map(
        (column) => column?.[minute - 1] ?? 0
      )
      expect(bid < 200 || ask > 9_800, one).toBe(true)
    }
    expect(more.length).toBeLessThan(wanted.length / 100)
  })

  it.each(["above-98@1", "above-98@2"])(
    "above 98 cents are all bought by %s, and nothing else is",
    (id) => {
      const rule = ruleOf(id)
      const windows = marketsWith(numbersOf(rule), WINDOWS)
      const purchases = bought(rule, windows)
      expect(purchases).toEqual(testedAbove98(windows))
      expect(purchases.length).toBeGreaterThan(200)
      expect(new Set(purchases.map((one) => one.split(" ")[2])).size).toBe(2)
      // The last look, one minute before the close, buys too.
      expect(purchases.some((one) => one.split(" ")[1] === "14")).toBe(true)
    }
  )

  it("are left out in a minute that the calendar keeps quiet, and in no other", () => {
    const rule = ruleOf("learned-odds@12")
    const windows = marketsWith(numbersOf(rule), WINDOWS)
    const isQuiet = (ts: number): boolean => (ts / MINUTE) % 60 < 20
    const all = bought(rule, windows)
    const isLeft = (one: Purchase): boolean => {
      const [open = 0, minute = 0] = one.split(" ").map(Number)
      return !isQuiet(open + minute * MINUTE)
    }
    const loud = all.filter(isLeft)
    expect(loud.length).toBeLessThan(all.length)
    expect(bought(rule, windows, isQuiet)).toEqual(loud)
  })
})
