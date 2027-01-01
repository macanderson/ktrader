/**
 * Shows that a bar which counts real readings only holds, and finds the numbers of a batch that nobody had
 * set (`PROGRAM_BATCH` in `@ktrader/core/factory/settings`), on made-up days only. The plan and its results
 * are in the private repository, issue 253.
 *
 *   npx tsx src/factory/numbers-study.ts words <seed> <count> >> words.jsonl    six worthless candidates a seed
 *   npx tsx src/factory/numbers-study.ts same <seed> <count> >> same.jsonl      one candidate beside 0, 24 and 96 planted items
 *   npx tsx src/factory/numbers-study.ts run <seed> <count> >> run.jsonl        one batch a seed, read honestly and one minute early
 *   cat *.jsonl | npx tsx src/factory/numbers-study.ts sum
 */
import { readFileSync } from "node:fs"

import type { BacktestStats, MarketBars } from "@ktrader/core/backtest"
import { plantsFor, readBatch } from "@ktrader/core/factory/batch"
import { makeBatch, reviewChecks } from "@ktrader/core/factory/planted-batch"
import type { PlantCheck } from "@ktrader/core/factory/planted-batch"
import { readItem, statedRate } from "@ktrader/core/factory/reading"
import { ruleProgram } from "@ktrader/core/factory/rule-program"
import { createRandom } from "@ktrader/core/math/random"
import { BOT_REACTION } from "@ktrader/core/rule"
import type { Rule } from "@ktrader/core/rule"
import { MIN_DAYS, MIN_TRADES } from "@ktrader/core/sim/stats"
// A study on made-up days. Nothing of the app imports this file.
// eslint-disable-next-line no-restricted-imports
import { fairMarkets, ruleWith } from "@ktrader/core/sim/testing"
import { triesBar } from "@ktrader/core/tries"

const MINUTE = 60_000
const DAYS = 28
const FAKES = 20
const SIZES = [1, 1.25, 1.5, 1.75]
const WINDOWS = 4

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

/** What the bar asks of a result. Kept instead of a word, so that one batch can be asked at every bar. */
type Seen = Pick<BacktestStats, "trades" | "days" | "net" | "t" | "margin">

interface Batch {
  kind: "run"
  seed: number
  fakes: Seen[]
  early: Seen[]
  plants: Record<string, Seen[]>
}
interface Words {
  kind: "words"
  seed: number
  seen: Seen[]
}
interface Same {
  kind: "same"
  seed: number
  isSame: boolean
}

const clears = (seen: Seen, tries: number): boolean =>
  seen.trades >= MIN_TRADES &&
  seen.days >= MIN_DAYS &&
  triesBar(seen as BacktestStats, tries).clears

const daysOf = (seed: number): MarketBars[] =>
  fairMarkets({ seed, count: DAYS * 96, bars: 15, stepMs: MINUTE })

const RUN = {
  delayMs: BOT_REACTION.delayMs,
  resultWaitMs: MINUTE,
  tries: 1,
  share: 0.8,
  days: DAYS,
}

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

const nextOf = (seed: number): (() => number) => {
  const random = createRandom(seed)
  return () => Math.floor(random.uniform() * 2 ** 32)
}
const ideaOf = (next: () => number): Rule => {
  const idea = IDEAS[next() % IDEAS.length]
  if (!idea) throw new Error("There is no such idea.")
  return idea
}

function wordsOf(seed: number): Words {
  const markets = daysOf(nextOf(seed)())
  return { kind: "words", seed, seen: IDEAS.map((rule) => read(rule, markets)) }
}

function sameOf(seed: number): Same {
  const next = nextOf(seed)
  const markets = daysOf(next())
  const rule = ideaOf(next)
  const start = () => ruleProgram(rule, BOT_REACTION)
  const alone = readItem(
    { id: "", orders: "take", from: 0, trades: markets, start },
    RUN
  )
  const batches = [20, 92].map((fakes) => {
    const { words, numbers } = readBatch({
      candidates: [{ id: "one", orders: "take", start }],
      trades: markets,
      reaction: BOT_REACTION,
      resultWaitMs: MINUTE,
      ...{ from: 0, days: DAYS, earlier: 0, share: 0.8, at: 0 },
      ...{ fakes, plants: WINDOWS, plantSize: 1.25, seed: next() },
    })
    return [words.get("one"), numbers["candidate: one"]]
  })
  const said = JSON.stringify([alone.word, alone.numbers])
  return {
    kind: "same",
    seed,
    isSame: batches.every((one) => JSON.stringify(one) === said),
  }
}

function batchOf(seed: number): Batch {
  const next = nextOf(seed)
  const markets = daysOf(next())
  const plantSeed = next()
  const plants = SIZES.flatMap((plantSize) =>
    plantsFor(
      {
        reaction: BOT_REACTION,
        resultWaitMs: MINUTE,
        from: 0,
        trades: markets,
        days: DAYS,
        fakes: FAKES,
        plants: WINDOWS,
        plantSize,
      },
      1,
      () => plantSeed
    ).map((plant) => ({
      ...plant,
      name: `${plantSize.toString()} ${plant.name}`,
    }))
  )
  const { items, key } = makeBatch({
    candidates: [{ id: "0", rule: ideaOf(next) }],
    markets,
    reaction: BOT_REACTION,
    dataset: { id: "made-up", version: "1", lockedFrom: Infinity },
    locked: false,
    fakes: FAKES,
    plants,
    seed: next(),
  })
  const seen: Batch = {
    kind: "run",
    seed,
    fakes: [],
    early: [],
    plants: Object.fromEntries(SIZES.map((size) => [size, []])),
  }
  for (const [n, { rule, markets: days }] of items.entries()) {
    const { kind, name } = key[n] ?? { kind: "candidate", name: "" }
    if (kind === "fake") {
      seen.fakes.push(read(rule, days))
      seen.early.push(read(rule, early(days)))
    }
    if (kind === "plant")
      seen.plants[name.split(" ")[0] ?? ""]?.push(read(rule, days))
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
const MARGINS = Array.from({ length: 17 }, (_, n) => n / 2)
const say = (text: string): void => void process.stdout.write(`${text}\n`)
const share = (part: number): string => `${(100 * part).toFixed(1)}%`

/** How often luck alone gives this many or more. */
function atLeast(count: number, of: number, rate: number): number {
  let term = (1 - rate) ** of
  let below = 0
  for (let n = 0; n < count; n++) {
    below += term
    term *= ((of - n) / (n + 1)) * (rate / (1 - rate))
  }
  return 1 - below
}

function sumWords(all: readonly Words[]): void {
  const seen = all.flatMap((one) => one.seen)
  if (seen.length === 0) return
  for (const tries of [1, 3, 6]) {
    const rate = statedRate(tries, DAYS)
    const passed = (list: readonly Seen[]): number =>
      list.filter((one) => clears(one, tries)).length
    const count = passed(seen)
    const each = IDEAS.map((_, n) =>
      share(passed(all.flatMap((one) => one.seen[n] ?? [])) / all.length)
    )
    say(
      `${tries.toString()} tries: ${count.toString()} of ${seen.length.toString()} worthless candidates pass, ${share(count / seen.length)}. Stated ${share(rate)}. Luck gives that many ${share(atLeast(count, seen.length, rate))} of the time. By rule: ${each.join(", ")}`
    )
  }
}

/** Passed fakes of each batch, and the highest rate that fits them. */
function sumFakes(all: readonly Batch[], form: "A" | "B", tries: number): void {
  const counted = form === "A" ? tries : tries + FAKES + WINDOWS
  const stated = statedRate(counted, DAYS)
  const passed = (list: readonly Seen[]): number =>
    list.filter((one) => clears(one, counted)).length
  const honest = all.map(({ fakes }) => passed(fakes))
  const leaking = all.map((one) => passed(one.early))
  const count = honest.reduce((so, one) => so + one, 0)
  const worst = Math.max(stated, upTo(count, all.length * FAKES))
  say(
    `\nForm ${form}, ${tries.toString()} tries: stated ${share(stated)}, ${count.toString()} of ${(all.length * FAKES).toString()} fakes passed, at most ${share(worst)}. A lab one minute early lets ${(leaking.reduce((so, one) => so + one, 0) / all.length).toFixed(1)} of ${FAKES.toString()} pass`
  )
  const check = (at: number, passes: number): PlantCheck => ({
    at,
    statedRate: stated,
    fakes: FAKES,
    fakesPassed: Array.from(
      { length: passes },
      (_, n) => `fake ${n.toString()}`
    ),
    fakesBroken: [],
    plantsFound: [],
    plantsMissed: [],
  })
  const random = createRandom(7)
  const years = Array.from({ length: YEARS }, () =>
    Array.from({ length: BATCHES }, (_, at) =>
      check(
        at,
        Array.from({ length: FAKES }, () => random.uniform()).filter(
          (one) => one < worst
        ).length
      )
    )
  )
  for (const margin of MARGINS) {
    const review = (checks: readonly PlantCheck[]) =>
      reviewChecks(checks, { misses: 2, margin })
    const isOff = (passes: number): boolean =>
      review([check(0, passes)]).firstReading === "off"
    const caught = leaking.filter(isOff).length / all.length
    let on = 0
    let doubted = 0
    for (const checks of years) {
      const { firstReading, inDoubt } = review(checks)
      if (firstReading === "on") on++
      for (const { after, before } of inDoubt)
        doubted += (before ?? BATCHES) - (after ?? -1) - 1
    }
    const isMet =
      isOff(FAKES) &&
      caught >= 0.95 &&
      on / YEARS >= 0.95 &&
      doubted / (YEARS * BATCHES) <= 0.05
    say(
      `  margin ${margin.toString()}: passes everything ${isOff(FAKES) ? "caught" : "NOT caught"}, early lab caught ${share(caught)}, honest still on ${share(on / YEARS)} and in doubt ${share(doubted / (YEARS * BATCHES))}${isMet ? "  MEETS 1 TO 3" : ""}`
    )
  }
}

function sumPlants(all: readonly Batch[]): void {
  const random = createRandom(8)
  const check = (at: number, found: readonly boolean[]): PlantCheck => ({
    at,
    statedRate: 0,
    fakes: FAKES,
    fakesPassed: [],
    fakesBroken: [],
    plantsFound: found.flatMap((is, n) => (is ? [n.toString()] : [])),
    plantsMissed: found.flatMap((is, n) => (is ? [] : [n.toString()])),
  })
  say("\nPlants, at 1 try:")
  for (const size of SIZES) {
    const rows = all.map(({ plants }) =>
      (plants[size] ?? []).map((one) => clears(one, 1))
    )
    const found = rows.flat()
    const row = (count: number): string => {
      const draw = (isHalfBlind: boolean): boolean[] => {
        const batch = rows[Math.floor(random.uniform() * rows.length)] ?? []
        return batch
          .slice(0, count)
          .map((is) => is && (!isHalfBlind || random.uniform() < 0.5))
      }
      let doubted = 0
      let shown = 0
      for (let year = 0; year < YEARS / 10; year++) {
        const checks = Array.from({ length: BATCHES }, (_, at) =>
          check(at, draw(false))
        )
        for (const { after, before } of reviewChecks(checks, { misses: 2 })
          .inDoubt)
          doubted += (before ?? BATCHES) - (after ?? -1) - 1
      }
      for (let go = 0; go < YEARS; go++) {
        const checks = Array.from({ length: 5 }, (_, at) =>
          check(at, draw(true))
        )
        if (reviewChecks(checks, { misses: 2 }).inDoubt.length > 0) shown++
      }
      return `${count.toString()} plants: ${share(doubted / ((YEARS / 10) * BATCHES))} in doubt, ${share(shown / YEARS)} shown`
    }
    say(
      `  size ${size.toString()}: found ${share(found.filter(Boolean).length / found.length)}. ${[1, 2, 3, 4].map(row).join("; ")}`
    )
  }
}

const [mode, first, count] = process.argv.slice(2)
const makers = { words: wordsOf, same: sameOf, run: batchOf }
if (mode === "words" || mode === "same" || mode === "run")
  for (let seed = Number(first); seed < Number(first) + Number(count); seed++)
    process.stdout.write(`${JSON.stringify(makers[mode](seed))}\n`)
else if (mode === "sum") {
  const all = readFileSync(0, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Batch | Words | Same)
  const same = all.filter((one) => one.kind === "same")
  say(
    `The same word and numbers beside 0, 24 and 96 planted items: ${same.filter(({ isSame }) => isSame).length.toString()} of ${same.length.toString()}`
  )
  sumWords(all.filter((one) => one.kind === "words"))
  const batches = all.filter((one) => one.kind === "run")
  say(`\n${batches.length.toString()} batches`)
  for (const form of ["A", "B"] as const)
    for (const tries of [1, 24]) sumFakes(batches, form, tries)
  sumPlants(batches)
} else
  throw new Error(
    "Say `words`, `same` or `run` with a seed and a count, or `sum`."
  )
