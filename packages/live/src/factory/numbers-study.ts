/**
 * Finds the three numbers of a batch that nobody had set (`PROGRAM_BATCH` in
 * `@ktrader/core/factory/settings`), on made-up days only.
 *
 *   npx tsx src/factory/numbers-study.ts run <first seed> <batches> >> batches.jsonl    about 8 s a batch
 *   npx tsx src/factory/numbers-study.ts sum < batches.jsonl
 *
 * `run` reads batches of 20 fakes and plants of each size with an honest judge, and the same fakes with a
 * lab whose index and odds are one minute early. `sum` draws years of batches from
 * those and plays them through `reviewChecks`.
 */
import { readFileSync } from "node:fs"

import type { MarketBars } from "@ktrader/core/backtest"
import { plantsFor } from "@ktrader/core/factory/batch"
import { makeBatch, reviewChecks } from "@ktrader/core/factory/planted-batch"
import type { PlantCheck } from "@ktrader/core/factory/planted-batch"
import { readItem, statedRate } from "@ktrader/core/factory/reading"
import { ruleProgram } from "@ktrader/core/factory/rule-program"
import { createRandom } from "@ktrader/core/math/random"
import { BOT_REACTION } from "@ktrader/core/rule"
import type { Rule } from "@ktrader/core/rule"
// A study on made-up days. Nothing of the app imports this file.
// eslint-disable-next-line no-restricted-imports
import { fairMarkets, ruleWith } from "@ktrader/core/sim/testing"

const MINUTE = 60_000
const DAYS = 28
const FAKES = 20
const SIZES = [1, 1.25, 1.5, 1.75]
const WINDOWS = 4
/** What a batch of two candidates with four plants counts. */
const TRIES = 2 + FAKES + 4

const IDEAS: Rule[] = [
  ruleWith({
    entry: { kind: "leader", pick: "leader" },
    filters: {
      price: { min: 60, max: 95 },
      secondsLeft: { min: 120, max: 600 },
    },
  }),
  ruleWith({
    entry: { kind: "leader", pick: "trailer" },
    filters: { price: { min: 5, max: 40 } },
  }),
  ruleWith({ entry: { kind: "always", side: "yes" } }),
  ruleWith({
    entry: { kind: "price_move", move: 8, seconds: 120, stance: "fade" },
  }),
  ruleWith({
    entry: { kind: "bitcoin_move", bps: 6, seconds: 120, stance: "follow" },
    maxEntries: 3,
  }),
  ruleWith({
    entry: { kind: "price_move", move: 5, seconds: 60, stance: "follow" },
    exit: { stop: 8 },
  }),
]

/** Every minute of the index and of our odds carries the stamp of the minute before. The quotes are right. */
const early = (markets: readonly MarketBars[]): MarketBars[] =>
  markets.map((market) => {
    const sooner = <T extends Uint16Array | Float64Array>(column: T): T =>
      column.map((value, bar) => column[bar + 1] ?? value) as T
    return {
      ...market,
      index: sooner(market.index),
      odds: sooner(market.odds),
    }
  })

interface Seen {
  seed: number
  rate: number
  fakes: number
  passed: number
  leaked: number
  found: Record<string, boolean[]>
}

function runOne(seed: number): Seen {
  const random = createRandom(seed)
  const next = (): number => Math.floor(random.uniform() * 2 ** 32)
  const markets = fairMarkets({
    seed: next(),
    count: DAYS * 96,
    bars: 15,
    stepMs: MINUTE,
  })
  const base = { reaction: BOT_REACTION, resultWaitMs: MINUTE, from: 0 }
  const plantSeed = next()
  const plants = SIZES.flatMap((plantSize) =>
    plantsFor(
      {
        ...base,
        trades: markets,
        days: DAYS,
        fakes: FAKES,
        plants: WINDOWS,
        plantSize,
      },
      TRIES,
      () => plantSeed
    ).map((plant) => ({
      ...plant,
      name: `${plantSize.toString()} ${plant.name}`,
    }))
  )
  const at = next() % IDEAS.length
  const ideas = [
    IDEAS[at],
    IDEAS[(at + 1 + (next() % (IDEAS.length - 1))) % IDEAS.length],
  ]
  const { items, key } = makeBatch({
    candidates: ideas.flatMap((rule, id) =>
      rule ? [{ id: id.toString(), rule }] : []
    ),
    markets,
    reaction: BOT_REACTION,
    dataset: { id: "made-up", version: "1", lockedFrom: Infinity },
    locked: false,
    fakes: FAKES,
    plants,
    seed: next(),
  })
  const reads = (rule: Rule, trades: readonly MarketBars[]): boolean =>
    readItem(
      {
        id: "",
        orders: "take",
        from: 0,
        trades,
        start: () => ruleProgram(rule, BOT_REACTION),
      },
      {
        delayMs: BOT_REACTION.delayMs,
        resultWaitMs: MINUTE,
        tries: TRIES,
        share: 0.8,
        days: DAYS,
      }
    ).word === "passed"
  const seen: Seen = {
    seed,
    rate: statedRate(TRIES, DAYS),
    fakes: 0,
    passed: 0,
    leaked: 0,
    found: Object.fromEntries(SIZES.map((size) => [size, []])),
  }
  for (const [n, { rule, markets: days }] of items.entries()) {
    const { kind, name } = key[n] ?? { kind: "candidate", name: "" }
    if (kind === "fake") {
      seen.fakes++
      if (reads(rule, days)) seen.passed++
      if (reads(rule, early(days))) seen.leaked++
    }
    if (kind === "plant")
      seen.found[name.split(" ")[0] ?? ""]?.push(reads(rule, days))
  }
  return seen
}

/** The highest rate that would still show this few in `of` one time in twenty. */
function upTo(count: number, of: number): number {
  let [low, high] = [count / of, 1]
  const chance = (rate: number): number => {
    let term = (1 - rate) ** of
    let sum = term
    for (let n = 1; n <= count; n++) {
      term *= ((of - n + 1) / n) * (rate / (1 - rate))
      sum += term
    }
    return sum
  }
  for (let step = 0; step < 60; step++) {
    const middle = (low + high) / 2
    if (chance(middle) > 0.05) low = middle
    else high = middle
  }
  return high
}

const BATCHES = 120
const YEARS = 2_000

function sum(seen: readonly Seen[]): void {
  const say = (text: string): void => void process.stdout.write(`${text}\n`)
  const share = (part: number): string => `${(100 * part).toFixed(1)}%`
  const total = (of: (one: Seen) => number): number =>
    seen.reduce((so, one) => so + of(one), 0)
  const fakes = total((one) => one.fakes)
  const passed = total((one) => one.passed)
  const rate = seen[0]?.rate ?? 0
  const worst = upTo(passed, fakes)
  say(
    `${seen.length.toString()} batches, ${fakes.toString()} fakes. Stated rate ${rate.toExponential(2)}, passed ${passed.toString()} (${(passed / fakes).toExponential(2)}, at most ${worst.toExponential(2)})`
  )
  const random = createRandom(7)
  const caught = (margin: number): number =>
    seen.filter(({ leaked, fakes: all }) => leaked > rate * all + margin)
      .length / seen.length
  say(
    `A lab one minute early: a fake passes in ${share(caught(0))} of batches, and the first reading is off after one batch with margin 0, 1, 2, 3, 5: ${[0, 1, 2, 3, 5].map((margin) => share(caught(margin))).join(", ")}`
  )

  const check = (
    at: number,
    passes: number,
    found: readonly boolean[]
  ): PlantCheck => ({
    at,
    statedRate: rate,
    fakes: FAKES,
    fakesPassed: Array.from(
      { length: passes },
      (_, n) => `fake ${n.toString()}`
    ),
    fakesBroken: [],
    plantsFound: found.flatMap((is, n) => (is ? [n.toString()] : [])),
    plantsMissed: found.flatMap((is, n) => (is ? [] : [n.toString()])),
  })
  const luck = (chance: number): number =>
    Array.from({ length: FAKES }, () => random.uniform()).filter(
      (one) => one < chance
    ).length
  say(
    `\nAn honest judge over ${BATCHES.toString()} batches, when fakes pass as often as the worst case says:`
  )
  for (const margin of [0, 1, 2, 3, 5]) {
    let on = 0
    for (let year = 0; year < YEARS; year++) {
      const checks = Array.from({ length: BATCHES }, (_, at) =>
        check(at, luck(worst), [])
      )
      if (reviewChecks(checks, { misses: 2, margin }).firstReading === "on")
        on++
    }
    say(`  margin ${margin.toString()}: still on ${share(on / YEARS)}`)
  }
  say(
    "\nPlants: found one by one. Then the share of batches in doubt for an honest judge, and how often five batches show a judge that finds half of what it should:"
  )
  for (const size of SIZES) {
    const rows = seen.map(({ found }) => found[size] ?? [])
    const all = rows.flat()
    const rateFound = all.filter(Boolean).length / all.length
    const row = (count: number): string => {
      const draw = (half: boolean): boolean[] => {
        const batch = rows[Math.floor(random.uniform() * rows.length)] ?? []
        return Array.from(
          { length: count },
          (_, n) =>
            (batch[n % WINDOWS] ?? true) && (!half || random.uniform() < 0.5)
        )
      }
      let doubted = 0
      let shown = 0
      for (let year = 0; year < YEARS / 10; year++) {
        const checks = Array.from({ length: BATCHES }, (_, at) =>
          check(at, 0, draw(false))
        )
        for (const { after, before } of reviewChecks(checks, { misses: 2 })
          .inDoubt)
          doubted += (before ?? BATCHES) - (after ?? -1) - 1
      }
      for (let go = 0; go < YEARS; go++)
        if (
          reviewChecks(
            Array.from({ length: 5 }, (_, at) => check(at, 0, draw(true))),
            { misses: 2 }
          ).inDoubt.length > 0
        )
          shown++
      return `${count.toString()} plants: ${share(doubted / ((YEARS / 10) * BATCHES))} in doubt, ${share(shown / YEARS)} shown`
    }
    say(
      `  size ${size.toString()}: found ${share(rateFound)}. ${[1, 2, 3, 4].map(row).join("; ")}`
    )
  }
}

const [mode, first, count] = process.argv.slice(2)
if (mode === "run")
  for (let seed = Number(first); seed < Number(first) + Number(count); seed++)
    process.stdout.write(`${JSON.stringify(runOne(seed))}\n`)
else if (mode === "sum")
  sum(
    readFileSync(0, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Seen)
  )
else throw new Error("Say `run` with a seed and a count, or `sum`.")
