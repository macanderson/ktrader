/**
 * Tests the two guards of a planted batch on made-up days: the canary for a lab that is early, and the sum over
 * all batches for a judge that passes too much. The plan and its results are in the private repository, issue 253.
 *
 *   npx tsx src/factory/testing/guards-study.ts spread <seed> <count> >> spread.jsonl   the canary of an honest lab alone
 *   npx tsx src/factory/testing/guards-study.ts run <seed> <count> >> run.jsonl         canaries in four labs, fakes in three, plants
 *   cat *.jsonl | npx tsx src/factory/testing/guards-study.ts sum
 *
 * In this order: the labs that are early, the canary and its strength, one batch (`batchOf`), then the sums over
 * all batches: `sumCanaries`, `sumFakes`, `sumPlants`.
 */
import { readFileSync } from "node:fs"

import type { MarketBars } from "@ktrader/core/backtest"
import { plantsFor } from "@ktrader/core/factory/batch"
import {
  followsIndex,
  makeBatch,
  reviewChecks,
} from "@ktrader/core/factory/planted-batch"
import type { PlantCheck } from "@ktrader/core/factory/planted-batch"
import { worthlessMarkets } from "@ktrader/core/factory/planted-days"
import { bandsOf, runProgram } from "@ktrader/core/factory/program"
import type { Program } from "@ktrader/core/factory/program"
import { readItem, statedRate } from "@ktrader/core/factory/reading"
import { ruleProgram } from "@ktrader/core/factory/rule-program"
import { PROGRAM_BATCH } from "@ktrader/core/factory/settings"
import { createRandom } from "@ktrader/core/math/random"
import { BOT_REACTION } from "@ktrader/core/rule"
import type { Rule } from "@ktrader/core/rule"
import { MIN_DAYS, MIN_TRADES } from "@ktrader/core/sim/stats"
// In a folder `testing` because it reads the helpers of the tests: nothing of the app imports it.
import { fairMarkets, ruleWith } from "@ktrader/core/sim/testing"
import { triesBar } from "@ktrader/core/tries"

const MINUTE = 60_000
const DAY = 86_400_000
const DAYS = 28
const { fakes: FAKES, canaryBar } = PROGRAM_BATCH
const WINDOWS = 4
const SIZES = [1.25, 1.5, 1.75]
const CANDIDATE = ruleWith({
  entry: { kind: "leader", pick: "leader" },
  filters: { price: { min: 60, max: 95 }, secondsLeft: { min: 120, max: 600 } },
})
/** What one bar later holds, under the stamp of this one. The quotes are right. */
const mislabelled = (markets: readonly MarketBars[]): MarketBars[] =>
  markets.map((market) => {
    const sooner = <T extends Uint16Array | Float64Array>(column: T): T =>
      column.map((value, bar) => column[bar + 1] ?? value) as T
    return { ...market, index: sooner(market.index), odds: sooner(market.odds) }
  })

/** Tells each bar one bar before it ends, under its true number. */
function toldSooner(program: Program, markets: readonly MarketBars[]): Program {
  const byTicker = new Map(markets.map((one) => [one.ticker, one]))
  return {
    ...program,
    see: (news) =>
      program.see({
        ...news,
        bars: news.bars.flatMap((told) => {
          const market = byTicker.get(told.ticker)
          const bar = told.bar + 1
          if (!market || bar >= market.bid.length) return []
          const at = (column: ArrayLike<number>): number => column[bar] ?? 0
          return [
            {
              ticker: told.ticker,
              bar,
              bid: at(market.bid),
              ask: at(market.ask),
              low: at(market.low),
              high: at(market.high),
              odds: at(market.odds),
              bigNet: at(market.bigNet),
              index: at(market.index),
            },
          ]
        }),
      }),
  }
}

/** Buys YES where it was told something that is stamped later than now. */
function stampCanary(): Program {
  const ends = new Map<string, { openTs: number; stepMs: number }>()
  const asks = new Map<string, number>()
  return {
    see({ ts, opened, bars, values }) {
      for (const one of opened) ends.set(one.ticker, one)
      for (const { ticker, bar, ask } of bars) {
        const market = ends.get(ticker)
        if (market && market.openTs + (bar + 1) * market.stepMs > ts)
          asks.set(ticker, ask)
      }
      for (const told of values) if (told.ts > ts) asks.set(told.ticker, 9_900)
    },
    decide({ ticker, position, orders }) {
      const ask = asks.get(ticker)
      asks.delete(ticker)
      if (!ask || position.qty !== 0 || orders.length > 0) return []
      return [
        {
          kind: "place",
          request: {
            ...{ ticker, book: "bid", price: ask, qty: 100, tif: "ioc" },
            ...{ postOnly: false, reduceOnly: false, expiresTs: null },
            reason: "",
          },
        },
      ]
    },
  }
}

const RUN = {
  delayMs: BOT_REACTION.delayMs,
  resultWaitMs: MINUTE,
  tries: 1,
  share: 0.8,
  days: DAYS,
}

/** Of each day: the contracts, and what they made in cents. */
type Canary = [number, number][]

function canary(
  program: Program,
  days: readonly MarketBars[],
  first: number
): Canary {
  const seen: Canary = Array.from({ length: DAYS }, () => [0, 0])
  const { trades } = runProgram(program, {
    ...{ trades: days, orders: "take" },
    ...RUN,
  })
  for (const { entryTs, qty, pnl } of trades) {
    const day = seen[Math.floor((entryTs - first) / DAY)]
    if (!day) throw new Error("A trade outside the days.")
    day[0] += qty / 100
    day[1] += pnl / 10_000
  }
  return seen
}

/** The mean of a day over its standard error, with `back` given for each contract. */
function strength(days: Canary, back: number): number {
  const made = days.map(([count, pnl]) => pnl + count * back)
  const mean = made.reduce((a, b) => a + b, 0) / made.length
  const spread = made.reduce((sum, one) => sum + (one - mean) ** 2, 0)
  return spread === 0
    ? 0
    : mean / Math.sqrt(spread / (made.length - 1) / made.length)
}

interface Spread {
  kind: "spread"
  seed: number
  days: Canary
}
interface Seen {
  trades: number
  days: number
  net: number
  t: number
  margin: number
}
type Lab = "honest" | "label" | "sooner" | "before"
interface Batch {
  kind: "run"
  seed: number
  follows: Record<Lab, Canary>
  stamps: Record<Lab, number>
  fakes: Record<"honest" | "label" | "before", Seen[]>
  plants: Record<string, Seen[]>
}

const nextOf = (seed: number): (() => number) => {
  const random = createRandom(seed)
  return () => Math.floor(random.uniform() * 2 ** 32)
}
const daysOf = (seed: number): MarketBars[] =>
  fairMarkets({ seed, count: DAYS * 96, bars: 15, stepMs: MINUTE })
const follows = (markets: readonly MarketBars[]): Program => {
  const [first] = markets
  if (!first) throw new Error("There are no days.")
  return ruleProgram(followsIndex(first), BOT_REACTION)
}
const openOf = (markets: readonly MarketBars[]): number =>
  markets[0]?.openTs ?? 0
const copyOf = (markets: readonly MarketBars[], seed: number): MarketBars[] =>
  worthlessMarkets(markets, bandsOf({ kind: "updown" }), seed)

function read(rule: Rule, trades: readonly MarketBars[]): Seen {
  const start = () => ruleProgram(rule, BOT_REACTION)
  const { numbers } = readItem(
    { id: "", orders: "take", from: 0, trades, start },
    RUN
  )
  if (!numbers.stats) throw new Error("A rule of the study is broken.")
  const { trades: count, days, net, t, margin } = numbers.stats
  return { trades: count, days, net, t, margin }
}

function spreadOf(seed: number): Spread {
  const next = nextOf(seed)
  const markets = daysOf(next())
  const copy = copyOf(markets, next())
  return {
    kind: "spread",
    seed,
    days: canary(follows(copy), copy, openOf(copy)),
  }
}

function batchOf(seed: number): Batch {
  const next = nextOf(seed)
  const markets = daysOf(next())
  const first = openOf(markets)
  const [canarySeed, plantSeed, batchSeed] = [next(), next(), next()]
  const copy = copyOf(markets, canarySeed)
  const shown: Record<Lab, MarketBars[]> = {
    honest: copy,
    sooner: copy,
    label: mislabelled(copy),
    before: copyOf(mislabelled(markets), canarySeed),
  }
  const inLab = (lab: Lab, program: Program): Canary =>
    canary(
      lab === "sooner" ? toldSooner(program, copy) : program,
      shown[lab],
      first
    )
  const each = <T>(make: (lab: Lab) => T): Record<Lab, T> => ({
    honest: make("honest"),
    label: make("label"),
    sooner: make("sooner"),
    before: make("before"),
  })
  const plants = SIZES.flatMap((plantSize) =>
    plantsFor(
      {
        ...{ reaction: BOT_REACTION, resultWaitMs: MINUTE, from: 0 },
        ...{ trades: markets, days: DAYS, fakes: FAKES, plants: WINDOWS },
        plantSize,
        canaryBar,
      },
      1,
      () => plantSeed
    ).map((plant) => ({
      ...plant,
      name: `${plantSize.toString()} ${plant.name}`,
    }))
  )
  const made = (days: MarketBars[], hidden: typeof plants) =>
    makeBatch({
      candidates: [{ id: "0", rule: CANDIDATE }],
      markets: days,
      reaction: BOT_REACTION,
      dataset: { id: "made-up", version: "1", lockedFrom: Infinity },
      locked: false,
      fakes: FAKES,
      plants: hidden,
      seed: batchSeed,
    })
  const seen: Batch = {
    kind: "run",
    seed,
    follows: each((lab) => inLab(lab, follows(copy))),
    stamps: each((lab) =>
      inLab(lab, stampCanary()).reduce((sum, [count]) => sum + count, 0)
    ),
    fakes: { honest: [], label: [], before: [] },
    plants: Object.fromEntries(SIZES.map((size) => [size, []])),
  }
  const { items, key } = made(markets, plants)
  for (const [n, { rule, markets: days }] of items.entries()) {
    const { kind, name } = key[n] ?? { kind: "candidate", name: "" }
    if (kind === "fake") {
      seen.fakes.honest.push(read(rule, days))
      seen.fakes.label.push(read(rule, mislabelled(days)))
    }
    if (kind === "plant")
      seen.plants[name.split(" ")[0] ?? ""]?.push(read(rule, days))
  }
  const late = made(mislabelled(markets), plants.slice(0, 1))
  for (const [n, { rule, markets: days }] of late.items.entries())
    if (late.key[n]?.kind === "fake") seen.fakes.before.push(read(rule, days))
  return seen
}

const say = (text: string): void => void process.stdout.write(`${text}\n`)
const share = (part: number): string => `${(100 * part).toFixed(1)}%`
const BATCHES = 120
const YEARS = 2_000

const clears = (seen: Seen, tries: number): boolean =>
  seen.trades >= MIN_TRADES &&
  seen.days >= MIN_DAYS &&
  triesBar(seen as Parameters<typeof triesBar>[0], tries).clears

/** How often luck alone gives `count` or fewer. */
function atMost(count: number, of: number, rate: number): number {
  let term = (1 - rate) ** of
  let sum = term
  for (let n = 1; n <= count; n++) {
    term *= ((of - n + 1) / n) * (rate / (1 - rate))
    sum += term
  }
  return sum
}

/** The highest rate that would still show this few in `of` one time in twenty. */
function upTo(count: number, of: number): number {
  let [low, high] = [count / of, 1]
  for (let step = 0; step < 60; step++) {
    const middle = (low + high) / 2
    if (atMost(count, of, middle) > 0.05) low = middle
    else high = middle
  }
  return high
}

/** The smallest number of batches after which `isShown` is true in 95 of 100 runs. */
function soonest(isShown: (batches: number) => boolean): number | null {
  for (let count = 1; count <= BATCHES; count++) {
    let shown = 0
    for (let run = 0; run < YEARS; run++) if (isShown(count)) shown++
    if (shown / YEARS >= 0.95) return count
  }
  return null
}

function sumCanaries(spread: readonly Spread[], all: readonly Batch[]): void {
  const days = spread.flatMap((one) => one.days)
  const contracts = days.reduce((sum, [count]) => sum + count, 0)
  const back = -days.reduce((sum, [, pnl]) => sum + pnl, 0) / contracts
  const free = spread.map((one) => strength(one.days, back))
  const sd = Math.sqrt(free.reduce((sum, t) => sum + t * t, 0) / free.length)
  const bar = canaryBar
  say(
    `Canary (ii), ${spread.length.toString()} honest batches: ${(contracts / days.length).toFixed(0)} contracts a day, each costs ${back.toFixed(2)} cents. With that given back its strength has spread ${sd.toFixed(2)}, from ${Math.min(...free).toFixed(1)} to ${Math.max(...free).toFixed(1)}. Bar ${bar.toFixed(2)}`
  )
  for (const lab of ["honest", "label", "sooner", "before"] as const) {
    const seen = all
      .map(({ follows: one }) => strength(one[lab], 0))
      .sort((a, b) => a - b)
    const alarms = seen.filter((t) => t > bar).length
    const stamped = all.filter(({ stamps }) => stamps[lab] > 0).length
    say(
      `  ${lab}: (ii) alarms in ${alarms.toString()} of ${all.length.toString()} (${share(alarms / all.length)}), strength ${(seen[0] ?? 0).toFixed(1)} to ${(seen.at(-1) ?? 0).toFixed(1)}. (i) alarms in ${stamped.toString()}`
    )
  }
}

function sumFakes(all: readonly Batch[], tries: number): void {
  const counted = tries + FAKES + WINDOWS
  const stated = statedRate(counted, DAYS)
  const of = all.length * FAKES
  const passed = (lab: keyof Batch["fakes"]): number[] =>
    all.map(({ fakes }) => fakes[lab].filter((s) => clears(s, counted)).length)
  const total = (list: readonly number[]): number =>
    list.reduce((a, b) => a + b, 0)
  const count = total(passed("honest"))
  const worst = Math.max(stated, upTo(count, of))
  say(
    `\n${tries.toString()} tries: stated ${share(stated)}, ${count.toString()} of ${of.toString()} honest fakes passed, at most ${(100 * worst).toFixed(3)}%. At least one passes in ${share(1 - (1 - worst) ** FAKES)} of batches, and that is the doubt. Batches with a passed fake: label ${share(passed("label").filter((n) => n > 0).length / all.length)}, before ${share(passed("before").filter((n) => n > 0).length / all.length)}`
  )
  const random = createRandom(7)
  const draw = (rate: number): number => {
    let hits = 0
    for (let n = 0; n < FAKES; n++) if (random.uniform() < rate) hits++
    return hits
  }
  const isOver = (sum: number, batches: number, margin: number): boolean => {
    const expected = stated * FAKES * batches
    return sum > expected + margin * Math.sqrt(Math.max(1, expected))
  }
  const years = Array.from({ length: YEARS }, () =>
    Array.from({ length: BATCHES }, () => draw(worst))
  )
  for (let margin = 0; margin <= 8; margin += 0.5) {
    const on = years.filter((year) => {
      let sum = 0
      return year.every((hits, n) => !isOver((sum += hits), n + 1, margin))
    }).length
    const lax = soonest((batches) => {
      let sum = 0
      for (let n = 1; n <= batches; n++)
        if (isOver((sum += draw(0.05)), n, margin)) return true
      return false
    })
    const isMet = on / YEARS >= 0.95 && isOver(FAKES, 1, margin)
    say(
      `  margin ${margin.toString()}: honest still on ${share(on / YEARS)}, passes everything ${isOver(FAKES, 1, margin) ? "off" : "NOT off"} in one batch, one fake of twenty off within ${lax?.toString() ?? "never"}${isMet ? "  MEETS" : ""}`
    )
  }
}

function sumPlants(all: readonly Batch[]): void {
  const random = createRandom(8)
  say("\nPlants, at 1 try:")
  for (const size of SIZES) {
    const rows = all.map(({ plants }) =>
      (plants[size] ?? []).map((one) => clears(one, 1))
    )
    const found = rows.flat()
    const words = [1, 2, 3, 4].map((count) => {
      const check = (at: number, isHalfBlind: boolean): PlantCheck => {
        const batch = rows[Math.floor(random.uniform() * rows.length)] ?? []
        const isFound = batch
          .slice(0, count)
          .map((is) => is && (!isHalfBlind || random.uniform() < 0.5))
        const named = (wanted: boolean): string[] =>
          isFound.flatMap((is, n) => (is === wanted ? [n.toString()] : []))
        return {
          ...{ at, statedRate: 0, fakes: FAKES },
          ...{ fakesPassed: [], fakesBroken: [] },
          ...{ plantsFound: named(true), plantsMissed: named(false) },
        }
      }
      const doubtOf = (batches: number, isHalfBlind: boolean) =>
        reviewChecks(
          Array.from({ length: batches }, (_, at) => check(at, isHalfBlind)),
          { misses: 2 }
        ).inDoubt
      let doubted = 0
      for (let year = 0; year < YEARS / 10; year++)
        for (const { after, before } of doubtOf(BATCHES, false))
          doubted += (before ?? BATCHES) - (after ?? -1) - 1
      const shown = soonest((limit) => doubtOf(limit, true).length > 0)
      return `${count.toString()} plants: ${share(doubted / ((YEARS / 10) * BATCHES))} in doubt, half-blind shown within ${shown?.toString() ?? "never"}`
    })
    say(
      `  size ${size.toString()}: found ${share(found.filter(Boolean).length / found.length)}. ${words.join("; ")}`
    )
  }
}

const [mode, first, count] = process.argv.slice(2)
if (mode === "spread" || mode === "run")
  for (let seed = Number(first); seed < Number(first) + Number(count); seed++)
    process.stdout.write(
      `${JSON.stringify(mode === "run" ? batchOf(seed) : spreadOf(seed))}\n`
    )
else if (mode === "sum") {
  const all = readFileSync(0, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Batch | Spread)
  const batches = all.filter((one) => one.kind === "run")
  sumCanaries(
    all.filter((one) => one.kind === "spread"),
    batches
  )
  for (const tries of [1, 24]) sumFakes(batches, tries)
  sumPlants(batches)
} else
  throw new Error("Say `spread` or `run` with a seed and a count, or `sum`.")
