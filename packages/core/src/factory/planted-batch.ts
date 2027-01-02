/**
 * Hides worthless rules (fakes) and rules with a known edge (plants) among the candidates that a judge
 * reads, and says afterwards what its words prove about the judge and the lab.
 *
 * `makeBatch` gives `items`, all of one form under new names in a drawn order, and `key`, which says what
 * each one is. The key stays with whoever made the batch until every word is in. `checkBatch` opens it, and
 * `reviewChecks` reads all checks of one judge so far.
 *
 * No number of the search is set here: how many fakes and plants, how large an edge, how often a plant may be
 * missed and how often the judge says that it errs are all arguments.
 *
 * Decided by the agent that built it, 31 December 2026 (no ADR number: cloud session):
 * - Changed by the lead session on 1 January 2027: one fake that passes puts its batch in doubt, and all batches
 *   together switch the first reading off, when more fakes passed than the stated rate and luck explain. Luck is
 *   `margin` times the root of the number that is expected, since it grows with that root: a fixed number would end
 *   an honest judge sooner or later. Left out, the margin is nothing. A canary that alarms switches it off at once.
 *   `PROGRAM_BATCH` in `settings.ts` holds the numbers that were tested.
 * - A fake has no worthless copy of the variables (`../variables`): what guards them is in `README.md` there,
 *   "The guard for fakes".
 * - A plant is missed twice when the same plant is missed in two checks with no find between them.
 */
import type { MarketBars } from "../backtest"
import { createRandom } from "../math/random"
import type { Rule } from "../rule"
import type { Price } from "../units"
import {
  daysWithEdge,
  plantProblem,
  worthlessDays,
  worthlessMarkets,
} from "./planted-days"
import type { PlantInput } from "./planted-days"

/**
 * What a judge reads. Nothing in it says whether it is real. `Of` is `{ rule }` in a batch of rules. In one
 * with programs it may be `{ program }` too, the name of one, and such a batch has `reads`.
 */
export type BatchItem<Of = { rule: Rule }> = Of & {
  id: string
  markets: readonly MarketBars[]
  /** What the program hears of and does not trade, out of the same days as `markets`. */
  reads?: readonly MarketBars[]
}

/** A candidate that is no rule. */
export interface ProgramName {
  program: string
  /** Only one that says "take" can be worthless by construction, so only such a one is used for fakes too. */
  orders: "take" | "wait"
}

/** What an item is. `name` is the candidate's own id, the kind of fake, or the name of the plant. */
export interface KeyEntry {
  id: string
  kind: "candidate" | "fake" | "plant"
  name: string
}

export interface Plant {
  /** Stays the same when it is put in again after a miss. */
  name: string
  rule: Rule
  /** After the fee and the spread, for each contract, in price units (100 = 1¢). */
  edge: Price
}

export interface BatchInput<Of = { rule: Rule }> extends Omit<
  PlantInput,
  "rule" | "tried"
> {
  candidates: readonly (Of & { id: string })[]
  /** For programs: what they hear of and do not trade. A fake and a plant hear of the same days as they trade. */
  reads?: readonly MarketBars[]
  /** How many worthless rules, one at least. */
  fakes: number
  /** One at least. */
  plants: readonly Plant[]
  seed: number
}

export interface Batch<Of = { rule: Rule }> {
  items: BatchItem<Of>[]
  key: KeyEntry[]
}

/**
 * Rules that do nothing but follow the last move, or bet against it. No other rule earns as much from
 * seeing one bar too far, so the first fakes of a batch are always the two that follow.
 */
function movers({ stepMs, kind }: MarketBars): { name: string; rule: Rule }[] {
  if (kind === "other") throw new Error("No rule trades markets of this kind.")
  const seconds = stepMs / 1_000
  const base: Omit<Rule, "entry"> = {
    version: 1,
    market: kind,
    filters: {
      secondsLeft: { min: 0, max: 900 },
      price: { min: 10, max: 90 },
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
  return (["follow", "fade"] as const).flatMap((stance) => [
    {
      name: `${stance} the index`,
      rule: {
        ...base,
        entry: { kind: "bitcoin_move", bps: 3, seconds, stance },
      },
    },
    {
      name: `${stance} the price`,
      rule: {
        ...base,
        entry: { kind: "price_move", move: 3, seconds, stance },
      },
    },
  ])
}

/** Follows the index's last bar and sells one bar later, as often as it can: the canary of `canary.ts`. */
export function followsIndex(market: MarketBars): Rule {
  const first = movers(market)[0]
  if (!first) throw new Error("There is no rule that follows the index.")
  const { rule } = first
  return {
    ...rule,
    exit: { ...rule.exit, after: market.stepMs / 1_000 },
    maxEntries: 100,
  }
}

function shuffled<T>(list: readonly T[], uniform: () => number): T[] {
  const cards = [...list]
  for (let last = cards.length - 1; last > 0; last--) {
    const other = Math.floor(uniform() * (last + 1))
    ;[cards[last], cards[other]] = [cards[other] as T, cards[last] as T]
  }
  return cards
}

/**
 * Hides fakes and plants among the candidates. The first two fakes follow the last move. The others run
 * the rules and programs of the candidates themselves, on days where those are worthless, so a fake looks like
 * what it is hidden among. Throws without a fake, without a plant, or with fewer than two fakes.
 */
export function makeBatch<Of extends { rule: Rule } | ProgramName>({
  candidates,
  fakes,
  plants,
  seed,
  reads,
  ...run
}: BatchInput<Of>): Batch<Of | { rule: Rule }> {
  if (!Number.isInteger(fakes) || fakes < 2)
    throw new RangeError(
      "A batch holds at least two fakes: one that follows the price and one that follows the index."
    )
  if (plants.length === 0)
    throw new RangeError("A batch holds at least one plant.")
  if (new Set(plants.map(({ name }) => name)).size < plants.length)
    throw new Error("Two plants have the same name.")
  const [first] = run.markets
  if (!first) throw new Error("There are no days to plant in.")

  type Made = Of | { rule: Rule }
  interface Worthless {
    name: string
    of: Made
  }
  const random = createRandom(seed)
  const uniform = (): number => random.uniform()
  const nextSeed = (): number => Math.floor(uniform() * 2 ** 32)
  const [followIndex, followPrice, ...others] = movers(first).map(
    ({ name, rule }): Worthless => ({ name, of: { rule } })
  )
  const own = candidates
    .filter((one) =>
      "rule" in one
        ? plantProblem(one.rule, { withEdge: false }) === null
        : one.orders === "take"
    )
    .map(({ id, ...of }): Worthless => ({
      name: `the ${"rule" in of ? "rule" : "program"} of ${id}`,
      of: of as unknown as Of,
    }))
  const more = shuffled(own.length > 0 ? own : others, uniform)
  const worthless = [followIndex, followPrice].flatMap((one) => one ?? [])
  while (worthless.length < fakes)
    worthless.push(...more.slice(0, fakes - worthless.length))

  const input = (rule: Rule): PlantInput => ({ ...run, rule, tried: 1 })
  /** The markets of a copy, parted as the real ones are. */
  const parted = (
    all: readonly MarketBars[]
  ): Pick<BatchItem, "markets" | "reads"> => ({
    markets: all.slice(0, run.markets.length),
    ...(reads && { reads: all.slice(run.markets.length) }),
  })
  const together = [...run.markets, ...(reads ?? [])]
  const fakeDays = ({ of }: Worthless): Pick<BatchItem, "markets" | "reads"> =>
    reads || !("rule" in of)
      ? parted(worthlessMarkets(together, run.bands, nextSeed()))
      : { markets: worthlessDays(input(of.rule), nextSeed()) }
  /** A plant is a rule, and rules hear of nothing else. */
  const plantDays = (
    rule: Rule,
    edge: Price
  ): Pick<BatchItem, "markets" | "reads"> => ({
    markets: daysWithEdge(input(rule), edge, nextSeed()),
    ...(reads && { reads: worthlessMarkets(reads, run.bands, nextSeed()) }),
  })
  const all = [
    ...candidates.map(({ id, ...of }) => ({
      kind: "candidate" as const,
      name: id,
      of: of as unknown as Made,
      days: { markets: run.markets, ...(reads && { reads }) },
    })),
    ...worthless.map((one) => ({
      kind: "fake" as const,
      ...one,
      days: fakeDays(one),
    })),
    ...plants.map(({ name, rule, edge }) => ({
      kind: "plant" as const,
      name,
      of: { rule },
      days: plantDays(rule, edge),
    })),
  ]
  const named = shuffled(all, uniform).map((one, at) => ({
    ...one,
    id: String(at + 1),
  }))
  return {
    // The spread of a generic type is an intersection, which TypeScript does not take for the union that it is.
    items: named.map(
      ({ id, of, days }) => ({ id, ...of, ...days }) as BatchItem<Made>
    ),
    key: named.map(({ id, kind, name }) => ({ id, kind, name })),
  }
}

/** The one word that a reading gives back. */
export type Word = "passed" | "not passed" | "broken"

/** What the planted items of one batch showed. Plain data, for the ledger. */
export interface PlantCheck {
  /** When the last word came in. */
  at: number
  /** How often a worthless rule passes this judge by its own account, for each reading. */
  statedRate: number
  /** Fakes that were read. A broken one was not. */
  fakes: number
  fakesPassed: string[]
  fakesBroken: string[]
  plantsFound: string[]
  /** Not passed or broken: a lab that cannot run a plant does not find it. */
  plantsMissed: string[]
  /** What the canary said of the lab. `blind` where it bought too little. Missing in checks without one. */
  canary?: "quiet" | "alarm" | "blind"
}

/** Opens the key. Throws when a word is missing: whoever leaves one out would hide what it says. */
export function checkBatch(
  key: readonly KeyEntry[],
  words: ReadonlyMap<string, Word>,
  { at, statedRate }: Pick<PlantCheck, "at" | "statedRate">
): PlantCheck {
  const read = key.map(({ id, kind, name }) => {
    const word = words.get(id)
    if (word === undefined) throw new Error(`Item ${id} got no word.`)
    return { kind, name, word }
  })
  const names = (
    kind: KeyEntry["kind"],
    fits: (word: Word) => boolean
  ): string[] =>
    read.flatMap((one) =>
      one.kind === kind && fits(one.word) ? [one.name] : []
    )
  return {
    at,
    statedRate,
    fakes: names("fake", (word) => word !== "broken").length,
    fakesPassed: names("fake", (word) => word === "passed"),
    fakesBroken: names("fake", (word) => word === "broken"),
    plantsFound: names("plant", (word) => word === "passed"),
    plantsMissed: names("plant", (word) => word !== "passed"),
  }
}

export interface Review {
  /**
   * The results that count no more until they were run again: those later than `after` and earlier than
   * `before`. `after` is the last good check before the trouble, null when there was none. `before` is the
   * first good one behind it, null while there is none.
   */
  inDoubt: { after: number | null; before: number | null; why: string[] }[]
  /** Whether the first reading may still admit. Off is for good: another version of the judge starts without checks. */
  firstReading: "on" | "off"
  /** `at` of the check that switched it off. Null while it is on. */
  offAt: number | null
}

const isBeyondLuck = (
  passed: number,
  expected: number,
  margin: number
): boolean => passed > expected + margin * Math.sqrt(Math.max(1, expected))

/**
 * What all checks of one version of the judge say, the oldest first. A check is good when its canary kept quiet, no
 * fake passed, none broke and no plant was missed. `misses` is how many times in a row a plant is missed before
 * results are in doubt. A blind canary puts its batch in doubt: nobody has looked. Too many passed fakes in all checks together, or one alarm, switch the first reading off.
 */
export function reviewChecks(
  checks: readonly PlantCheck[],
  { misses, margin = 0 }: { misses: number; margin?: number }
): Review {
  if (!(margin >= 0)) throw new RangeError("The margin is zero or more.")
  if (!Number.isInteger(misses) || misses < 1)
    throw new RangeError(
      "A plant is missed at least once before it says anything."
    )
  const inDoubt: Review["inDoubt"] = []
  const missed = new Map<string, number>()
  let good: number | null = null
  let open: Review["inDoubt"][number] | null = null
  let passed = 0
  let expected = 0
  let offAt: number | null = null
  let last = -Infinity
  for (const check of checks) {
    if (!(check.at > last))
      throw new Error("The checks are not in the order of time.")
    last = check.at
    for (const name of check.plantsFound) missed.delete(name)
    for (const name of check.plantsMissed)
      missed.set(name, (missed.get(name) ?? 0) + 1)
    passed += check.fakesPassed.length
    expected += check.statedRate * check.fakes
    const isEarly = check.canary === "alarm"
    const isBlind = check.canary === "blind"
    if (isEarly || isBeyondLuck(passed, expected, margin)) offAt ??= check.at

    const why = [
      ...(isEarly ? ["The canary found the lab early."] : []),
      ...(isBlind ? ["The canary bought too little to see anything."] : []),
      ...check.fakesPassed.map((name) => `The fake "${name}" passed.`),
      ...check.plantsMissed
        .filter((name) => (missed.get(name) ?? 0) >= misses)
        .map(
          (name) => `The plant "${name}" was missed ${missed.get(name)} times.`
        ),
    ]
    if (why.length > 0) {
      if (open === null) {
        open = { after: good, before: null, why: [] }
        inDoubt.push(open)
      }
      open.why.push(...why)
    }
    // A plant that was missed before and is not in this check is still out.
    const isClean = check.fakesPassed.length + check.fakesBroken.length === 0
    if (!isEarly && !isBlind && isClean && missed.size === 0) {
      if (open !== null) open.before = check.at
      open = null
      good = check.at
    }
  }
  return {
    inDoubt,
    firstReading: offAt === null ? "on" : "off",
    offAt,
  }
}
