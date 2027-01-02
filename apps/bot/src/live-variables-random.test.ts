/**
 * Wants, drops and failures at random moments, so that a runner starts in the middle of markets
 * again and again: a number that is not null is the table's. Made-up markets only.
 */
import { createRandom } from "@ktrader/core/testing/random"
import type { MarketEvent } from "@ktrader/core/variables/events"
import { columnOf, createRegistry } from "@ktrader/core/variables/registry"
import { createSeconds } from "@ktrader/core/variables/seconds"
import {
  ALL_SETTINGS,
  inOrder,
  madeUpFacts,
  madeUpMarket,
  madeUpMinutes,
  NOON,
  TICKER,
} from "@ktrader/core/variables/testing"
import { closeOf } from "@ktrader/kalshi/tickers"
import { describe, expect, it } from "vitest"

import {
  ALL_ASSETS,
  ASIDE,
  broken,
  emptyTallies,
  input,
  keptStore,
  modelWith,
  OTHER,
  PAST,
  rig,
  save,
  SECOND,
  SERIES,
} from "./testing/variables-hour"

const all = createRegistry(ALL_SETTINGS)
const RAW = all.variables.map((one) => input(columnOf(one), one.of))
const SECONDS = 700

const market = (
  seed: number,
  ticker: string,
  index: string | null,
  after: number
): MarketEvent[] => {
  const from = NOON + after * SECOND
  const named = ticker.startsWith(SERIES) ? "TESTI" : "TESTJ"
  return [
    ...madeUpMarket({
      seed,
      from,
      seconds: SECONDS - after,
      ticker,
      index,
    }),
    madeUpFacts(
      from + SECOND,
      { openTs: NOON, closeTs: closeOf(ticker) ?? 0, index: named },
      ticker
    ),
    ...madeUpMinutes(
      Math.floor((SECONDS - after) / 60) - 1,
      NOON + Math.ceil(after / 60) * 60 * SECOND,
      undefined,
      ticker
    ),
  ]
}

describe("a runner that starts again and again", () => {
  it("gives no number that the table does not have", async () => {
    const stream = inOrder([
      // All trades of the connection are complete from here.
      { type: "complete", tickers: null, seenTs: NOON },
      ...market(3, TICKER, "TESTI", 0),
      ...market(4, ASIDE, "TESTJ", 0),
      ...market(5, OTHER, null, 300),
    ])
    const store = await keptStore(emptyTallies(PAST, ALL_ASSETS, all), {
      of: all,
      assets: ALL_ASSETS,
    })
    const wanted = [
      { series: SERIES, index: "TESTI", tickers: [TICKER, OTHER] },
      { series: "KXASIDE15M", index: "TESTJ", tickers: [ASIDE] },
    ].map((one) => ({ ...one, is: false, hash: "" }))
    for (const one of wanted)
      one.hash = await save(
        store,
        modelWith(RAW, { of: all, asset: one.series })
      )
    const table = createSeconds({
      registry: all,
      closeOf,
      tallies: () => emptyTallies(PAST, ALL_ASSETS, all),
    })
    const one = rig(store, NOON - SECOND)
    const random = createRandom(11)
    let numbers = 0
    const differing = new Set<string>()
    let looked = NOON
    for (const event of stream) {
      one.clock.runUntil(event.seenTs)
      one.variables.hear(event)
      table.hear(event)
      await one.variables.settled()
      const now = one.clock.now()
      if (now - looked < 700) continue
      looked = now
      // Now and then all go at once: then the runner goes, and a new one starts.
      const isAll = random.uniform() < 0.01
      for (const use of wanted) {
        if (isAll && use.is) {
          one.variables.drop(use.hash, use.series)
          use.is = false
        }
        const roll = random.uniform()
        if (roll < (use.is ? 0.01 : 0.05)) {
          if (use.is) one.variables.drop(use.hash, use.series)
          else one.variables.want(use.hash, use.series, use.index)
          use.is = !use.is
        }
      }
      if (random.uniform() < 0.003)
        one.variables.hear(broken(`${SERIES}-30JAN021300-00`, now))
      table.advance(now)
      for (const use of wanted.filter(({ is }) => is))
        for (const ticker of use.tickers) {
          const { reading } = one.variables.oddsOf(use.hash, ticker, now, 0.5)
          reading?.inputs.forEach((got, i) => {
            const { column, of } = RAW[i] ?? { column: "", of: "market" }
            const row = table.latest(of === "market" ? ticker : use.index)
            const has = row?.raw[table.columns[of].indexOf(column)]
            if (got === null) return
            numbers += 1
            if (got !== has) differing.add(`${ticker} ${column}`)
          })
        }
    }
    expect([...differing]).toEqual([])
    expect(numbers).toBeGreaterThan(3_000)
  }, 120_000)
})
