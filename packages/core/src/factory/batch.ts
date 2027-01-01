/**
 * One batch of first readings: hides fakes and plants among the candidates, reads each item the same way,
 * and opens the key once every word is in. `readItem` is handed programs without names, so nothing tells
 * it which are planted.
 *
 * What no fake tests: a program whose orders wait (P3 cannot make a worthless copy of one), and a variable that
 * sees too far. A copy gets the real variables, and they say nothing about the results that were drawn for it.
 * The proof for variables is the registry's own (`variables/README.md`).
 */
import type { MarketBars } from "../backtest"
import { createRandom } from "../math/random"
import { normInv } from "../math/normal"
import type { Reaction, Rule } from "../rule"
import { MIN_DAYS, neededT, summarize } from "../sim/stats"
import { errorsForTries, standardError } from "../tries"
import { PRICE_ONE } from "../units"
import { canaryOn } from "./canary"
import { checkBatch, makeBatch } from "./planted-batch"
import type { Plant, PlantCheck, Word } from "./planted-batch"
import { worthlessMarkets } from "./planted-days"
import { runProgram } from "./program"
import type { Program, ProgramRunInput } from "./program"
import { momentsOf, readItem, statedRate, steadiness, wordAt } from "./reading"
import type { ItemReading, ReadingNumbers } from "./reading"
import { byRoundDay } from "./rounds"
import { ruleProgram } from "./rule-program"

export interface BatchCandidate {
  id: string
  orders: "take" | "wait"
  /** `FreezeLine.mostContracts`. */
  most?: number
  /** A new one each time: it is asked once for the candidate and once for each fake made of it, twice where that broke. */
  start: () => Program
}

export interface ReadBatchInput extends Pick<
  ProgramRunInput,
  "trades" | "reads" | "values" | "fees" | "bands" | "resultWaitMs"
> {
  candidates: readonly BatchCandidate[]
  reaction: Reaction
  /** Only markets that opened at this moment or later count. Those before are there to learn from. */
  from: number
  /** How many days are read. */
  days: number
  /** The readings before that touched one of these days. */
  earlier: number
  fakes: number
  plants: number
  /** How many times the smallest edge that the bar should find `PLANT_FOUND` of the time. */
  plantSize: number
  /** From this strength on the canary alarms. */
  canaryBar: number
  /** The Kelly share that growth is counted at. */
  share: number
  seed: number
  at: number
}

export interface BatchReading {
  tries: number
  /** Of nobody when the canary alarms: then no candidate has run. */
  words: Map<string, Word>
  check: PlantCheck
  /** For the ledger, sealed. */
  numbers: Record<string, ReadingNumbers>
  /** What each candidate bought in this very reading, until it broke if it did. Never for the ledger. */
  moments: Map<string, Set<string>>
  /** The candidates whose program ended on the way: `ItemReading.hasEnded`. */
  ended: ReadonlySet<string>
}

/** The days or their markets say too little for a batch, whoever is read on them. No candidate has run by then. */
export class ThinDays extends Error {
  override name = "ThinDays"
}

/** How often a planted edge of size 1 should be found: a start value of the factory's settings. */
const PLANT_FOUND = 0.8
/** The dearest price that a plant pays, so that there is room above it for an edge. */
const DEAREST = 70
const HOUR = 3_600_000
const DAY = 24 * HOUR

/**
 * How long before its close a contract can be bought and still be a bet of its own: its whole life, or for one that
 * lives longer than a day the time since the settlement before it (`rounds.ts`), and an hour at most, which is all that a
 * rule on a level can ask for. Settlements within ten minutes are taken for one.
 */
function reachOf(markets: readonly MarketBars[]): number {
  const life = Math.max(...markets.map((one) => one.closeTs - one.openTs))
  if (life <= DAY) return life
  const ends = [...new Set(markets.map(({ closeTs }) => closeTs))]
  ends.sort((a, b) => a - b)
  const gaps = ends.flatMap((end, at) => {
    const gap = end - (ends[at - 1] ?? -Infinity)
    return gap > 600_000 ? [gap] : []
  })
  return Math.min(HOUR, ...gaps)
}

/** Takes the side that is ahead, in one part of the time `reach` before the close. Plant number `at` of `count`. */
function plantRule(
  { kind }: MarketBars,
  reach: number,
  at: number,
  count: number
): Rule {
  if (kind === "other")
    throw new ThinDays(
      "No rule trades markets of this kind, so nothing can be planted."
    )
  const life = reach / 1_000
  // The first tenth of its life a contract has hardly moved, and in the last one few prices are in reach.
  const left = (part: number): number =>
    Math.round(life * (0.9 - (0.8 * part) / count))
  return {
    version: 1,
    market: kind,
    entry: { kind: "leader", pick: "leader" },
    filters: {
      secondsLeft: { min: left(at + 1), max: left(at) },
      price: { min: 50, max: DEAREST },
      maxSpread: 10,
      hours: null,
      skipNews: false,
    },
    order: { kind: "take", maxSlippage: 0 },
    exit: {
      target: null,
      stop: null,
      after: null,
      beforeClose: null,
      onReversal: false,
      targetStyle: "take",
    },
    size: { kind: "contracts", contracts: 1 },
    maxEntries: 1,
    cooldown: 0,
  }
}

/**
 * Plants whose edge follows from the bar: what a judge with these tries and days finds `PLANT_FOUND` of the
 * time, times `plantSize`. The error comes from a worthless copy, so no real result goes into it.
 */
export function plantsFor(
  {
    trades: markets,
    from,
    days,
    plants,
    plantSize,
    bands,
    fees,
    reaction,
    resultWaitMs,
  }: Omit<ReadBatchInput, "candidates" | "seed" | "share" | "at" | "earlier">,
  tries: number,
  nextSeed: () => number
): Plant[] {
  const [first] = markets
  if (!first) throw new ThinDays("There are no days to plant in.")
  const { delayMs } = reaction
  const away =
    plantSize *
    (Math.max(errorsForTries(tries), neededT(tries, days)) +
      normInv(PLANT_FOUND))
  const copy = worthlessMarkets(markets, bands, nextSeed())
  const counted = new Set(
    copy.flatMap(({ ticker, openTs }) => (openTs >= from ? [ticker] : []))
  )
  const reach = reachOf(markets)
  return Array.from({ length: plants }, (_, at): Plant => {
    const rule = plantRule(first, reach, at, plants)
    const { trades } = runProgram(ruleProgram(rule, { delayMs, fees, bands }), {
      ...{ trades: copy, delayMs, fees, bands, resultWaitMs },
      orders: "take",
    })
    const own = byRoundDay(trades.filter(({ ticker }) => counted.has(ticker)))
    const error = standardError(summarize(own))
    // As `readingStats` will measure it.
    const wider = Math.sqrt(steadiness(own, days))
    const edge = error === null ? Infinity : Math.ceil((away * error) / wider)
    // 2 cents of fee at most.
    if (edge > PRICE_ONE - (DEAREST + 2) * 100)
      throw new ThinDays(
        "These days hold too few results to plant an edge that the bar could find."
      )
    return {
      name: `plant ${(at + 1).toString()} of ${plants.toString()}`,
      rule,
      edge,
    }
  })
}

/** Throws for days that are too few: then nobody is read. */
export function readBatch(input: ReadBatchInput): BatchReading {
  const { candidates, trades, reads, values, reaction, from, days } = input
  const { fees, bands, resultWaitMs, fakes, earlier, share, at } = input
  if (days < MIN_DAYS) throw new ThinDays("These are too few days to read.")
  const { delayMs } = reaction
  const random = createRandom(input.seed)
  const nextSeed = (): number => Math.floor(random.uniform() * 2 ** 32)
  const tries = earlier + candidates.length
  const strength = canaryOn(worthlessMarkets(trades, bands, nextSeed()), {
    ...{ reaction, resultWaitMs, fees, bands, from, days },
  })
  const canary =
    strength === null ? "blind" : strength > input.canaryBar ? "alarm" : "quiet"
  if (canary === "alarm")
    return {
      ...{ tries, words: new Map(), numbers: {}, moments: new Map() },
      ended: new Set(),
      check: {
        ...{ at, statedRate: 0, fakes: 0, fakesPassed: [], fakesBroken: [] },
        ...{ plantsFound: [], plantsMissed: [], canary },
      },
    }
  const { items, key } = makeBatch({
    candidates: candidates.map(({ id, orders }) => ({
      ...{ id, program: id },
      orders,
    })),
    markets: trades,
    reads: reads ?? [],
    reaction,
    dataset: { id: "reading", version: "1", lockedFrom: Infinity },
    locked: false,
    fees,
    bands,
    fakes,
    plants: plantsFor(input, tries, nextSeed),
    seed: nextSeed(),
  })
  const byId = new Map(candidates.map((one) => [one.id, one]))
  const real = new Map(
    key.flatMap(({ id, kind, name }) =>
      kind === "candidate" ? [[id, name] as const] : []
    )
  )
  const words = new Map<string, Word>()
  const numbers: BatchReading["numbers"] = {}
  const moments: BatchReading["moments"] = new Map()
  const ended = new Set<string>()
  /** Candidates with a broken fake. */
  const unchecked = new Set<string>()
  for (const item of items) {
    const own = "rule" in item ? undefined : byId.get(item.program)
    const start =
      "rule" in item
        ? () => ruleProgram(item.rule, { delayMs, fees, bands })
        : own?.start
    if (!start) throw new Error("A candidate of the batch has no program.")
    const readOnce = (): ItemReading =>
      readItem(
        {
          id: item.id,
          start,
          most: own?.most,
          orders: "rule" in item ? "take" : item.orders,
          trades: item.markets,
          reads: item.reads,
          values,
          from,
        },
        { delayMs, resultWaitMs, fees, bands, tries, share, days }
      )
    const read = readOnce()
    if (read.word === "broken" && own && !real.has(item.id)) {
      // It breaks on worthless days, so its fakes say nothing of the judge. Once may have been the machine.
      if (readOnce().word !== "broken")
        throw new Error(
          `${own.id} ended on the way in one of two runs, so nothing is said. Do the same start again.`
        )
      unchecked.add(own.id)
    }
    words.set(item.id, read.word)
    numbers[item.id] = read.numbers
    const name = real.get(item.id)
    if (name === undefined) continue
    moments.set(name, momentsOf(read.trades))
    if (read.hasEnded) ended.add(name)
  }
  // One lucky fake is a doubt, so the fakes are held to the bar of every item in the batch. The key is open by now.
  const counted = tries + items.length - candidates.length
  for (const { id, kind } of key) {
    const stats = numbers[id]?.stats
    if (kind === "fake" && stats) words.set(id, wordAt(stats, counted))
  }
  const check: PlantCheck = {
    ...checkBatch(key, words, { at, statedRate: statedRate(counted, days) }),
    canary,
  }
  const nameOf = new Map(
    // Many fakes have one name, and each keeps its numbers.
    key.map(({ id, kind, name }, at) => [
      id,
      kind === "fake" ? `fake: ${name} ${at.toString()}` : `${kind}: ${name}`,
    ])
  )
  return {
    tries,
    check,
    moments,
    ended,
    words: new Map(
      [...real].map(([id, name]) => [
        name,
        unchecked.has(name) ? "broken" : (words.get(id) ?? "broken"),
      ])
    ),
    numbers: Object.fromEntries(
      Object.entries(numbers).map(([id, one]) => [nameOf.get(id) ?? id, one])
    ),
  }
}
