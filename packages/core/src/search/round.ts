/**
 * One round of the search, in steps that each take a moment. It can stop after any step:
 * `state` is plain data, and a round that starts from it goes on behind it. What a part
 * scored before it was saved is scored again in the same order with the same result.
 *
 * The order of a round: score the next rules of the lane bought plainly, then the best of
 * them in every way to trade, then the bar, then one replay for each group of near-copies,
 * then one check each for the few that add most. `tiers.ts` has the bars.
 *
 * The days of the check are not at hand before the last stage asks for them
 * (`RoundInput.openCheck`), and nothing that they say goes back into the plan.
 */
import type { BacktestStats } from "../backtest"
import type { Bits } from "./bits"
import { confirmed, replayed } from "./confirm"
import type { Confirmed } from "./confirm"
import { cover, regionOf } from "./coverage"
import type { Coverage } from "./coverage"
import type { Looks } from "./looks"
import { luckMeter } from "./luck"
import type { LuckMeter } from "./luck"
import { inEveryWay, neighboursOf, placesOf } from "./plan"
import type { Cuts, Lane, SearchPlan, Variant } from "./plan"
import { searchHash } from "./rule"
import type { SearchRule } from "./rule"
import { boughtBits, strengthOf } from "./score"
import type { DaySpan, Scorer, SearchTrade } from "./score"
import {
  barOf,
  BROAD,
  checkProblem,
  isScoredWell,
  isThick,
  MOST_CHECKS,
  MOST_CHECKS_EVER,
  MOST_REPLAYS,
  replayProblem,
} from "./tiers"
import type { Bar, RoundLuck } from "./tiers"
import { chosen, COPY_SHARE, groupsOf, overlapOf, pairOf } from "./together"
import type { PairFigures, Track } from "./together"
import { toRule } from "./translate"
import { summarize } from "../sim/stats"
import { PRICE_ONE } from "../units"

/** Rules that are kept for the tiers behind, the best first. */
const MOST_KEPT = 1_000
/** Of those that pass the first bar, so many are looked at with their neighbours. */
const MOST_SIFTED = 300
/** Rules scored in one step, and rules that are looked at with their neighbours in one. */
const AT_ONCE = 25
const SIFTED_AT_ONCE = 5
/** Of an account, what one trade costs when growth is compared. */
export const FIXED_STAKE = 0.1

export type Stage = "conditions" | "ways" | "sift" | "replay" | "check" | "done"

export interface Kept {
  rule: SearchRule
  hash: string
  /** Price units for a contract, after fees. */
  net: number
  t: number
  trades: number
  days: number
  pnl: number
}

/** One group of near-copies, by the rule that stands for it. */
export interface Stands extends Kept {
  /** Rules in the group that passed the first bar. */
  group: number
  /** The share of its neighbours that earn after fees. */
  broad: number
}

export interface ReplayResult {
  hash: string
  result: Confirmed
  /** Why it stops here. Null when it passed. */
  problem: string | null
}

export interface CheckResult {
  hash: string
  /** What it adds to what is there: `addsTo`, on the search days. */
  adds: number
  /** How many rules the round checked. */
  together: number
  plain: BacktestStats
  late: BacktestStats
  problem: string | null
  /** Against what the bots trade and against the others that were checked, on the search days. */
  pairs: { name: string; figures: PairFigures }[]
}

export interface RoundState {
  number: number
  plan: { id: string; version: number }
  lane: string
  stage: Stage
  /** Places in the order of the lane: the next rule, the first one of this round, and the end of it. */
  next: number
  from: number
  to: number
  /** The sets of conditions that are tried in every way, the best plain ones, and the next of them. */
  best: Variant[]
  nextWay: number
  /** Rules scored in this round. `copies` of them made the very same trades as one before. */
  scored: number
  copies: number
  /** Rules left out because an earlier round had scored them. */
  known: number
  maxima: number[]
  /** The same for the sets that are tried in every way: bought plainly, and with their ways. */
  plainMaxima: number[]
  waysMaxima: number[]
  coverage: Coverage
  kept: Kept[]
  bar: Bar | null
  passed: number
  stands: Stands[]
  /** Groups in which every order waits. Bars do not say what those get, so they wait for a replay of recorded books. */
  needBooks: number
  replays: ReplayResult[]
  /** Those whose place in the check was given, in order. */
  toCheck: { hash: string; adds: number }[]
  checks: CheckResult[]
}

/** What earlier rounds and earlier parts of this one have scored. */
export interface Ledger {
  hashes: Set<string>
  /** One number for the trades that a rule made: two rules with the same trades share it. */
  prints: Set<number>
}

export interface RoundInput {
  plan: SearchPlan
  lane: Lane
  cuts: Cuts
  /** All of the lane in its order: `variantsOf`. */
  variants: readonly Variant[]
  /** The search days alone. */
  looks: Looks
  scorer: Scorer
  ledger: Ledger
  /** Independent tries of all rounds before: `Bar.effectiveEver` of the last one. */
  triesBefore: number
  /** What was checked in earlier rounds on these days, whatever came of it. Each idea is checked once. */
  checkedBefore: readonly SearchRule[]
  /** The days of the check, which nobody reads before. */
  openCheck: () => Promise<{ looks: Looks; scorer: Scorer }>
}

export interface RoundSteps {
  state(): RoundState
  /** False once the round is done. */
  step(): Promise<boolean>
  /** The hashes and prints that were scored since the last call, for the ledger that is stored. */
  takeScored(): { hash: string; print: number }[]
}

export const newRound = (
  number: number,
  plan: SearchPlan,
  lane: Lane,
  from: number,
  size: number
): RoundState => ({
  number,
  plan: { id: plan.id, version: plan.version },
  lane: lane.id,
  stage: "conditions",
  next: from,
  from,
  to: Math.min(size, from + lane.perRound),
  best: [],
  nextWay: 0,
  ...{ scored: 0, copies: 0, known: 0 },
  maxima: [],
  plainMaxima: [],
  waysMaxima: [],
  coverage: {},
  kept: [],
  bar: null,
  passed: 0,
  stands: [],
  needBooks: 0,
  replays: [],
  toCheck: [],
  checks: [],
})

const spanOf = (looks: Looks): DaySpan => ({ from: 0, to: looks.days.length })

/** What a rule did, for comparing it with others. */
export function trackOf(
  looks: Looks,
  trades: readonly SearchTrade[],
  stake = FIXED_STAKE
): Track {
  const growth = new Float64Array(looks.days.length)
  const traded = new Uint8Array(looks.days.length)
  const atRisk = new Map<number, [number, number]>()
  for (const { row, qty, paid, fees, pnl } of trades) {
    const day = looks.dayOf[row >>> 1] ?? 0
    traded[day] = 1
    growth[day] = (growth[day] ?? 0) + (stake * pnl) / (paid + fees)
    const cents = (paid + fees) / qty / 100
    const gain = PRICE_ONE / 100 - cents
    // What it loses when YES wins, and when NO wins. Below zero it earns.
    const mine: [number, number] =
      (row & 1) === 0 ? [-gain, cents] : [cents, -gain]
    atRisk.set(Math.floor(row / (looks.each * 2)), mine)
  }
  return { bought: boughtBits(looks, trades), growth, traded, atRisk }
}

/** One number for what a rule did. Two rules with other trades share one by chance once in many billions. */
const printOf = (trades: number, pnl: number, paid: number): number =>
  (trades * 1_000_003 + pnl * 31 + paid * 7_919) % Number.MAX_SAFE_INTEGER

export function roundSteps(input: RoundInput, started: RoundState): RoundSteps {
  const { plan, lane, cuts, variants, looks, scorer, ledger } = input
  const state: RoundState = {
    ...started,
    coverage: { ...started.coverage },
    kept: [...started.kept],
    replays: [...started.replays],
    checks: [...started.checks],
  }
  const span = spanOf(looks)
  const places = placesOf(lane, cuts)
  const seed = plan.seed + 7_919 * state.number
  const meter: LuckMeter = luckMeter(span, seed, state.maxima)
  const plainMeter = luckMeter(span, seed, state.plainMaxima)
  const waysMeter = luckMeter(span, seed, state.waysMaxima)
  let fresh: { hash: string; print: number }[] = []
  let check: Awaited<ReturnType<RoundInput["openCheck"]>> | null = null

  /** Scores a rule and counts it, unless that was done before. */
  function count({ rule, hash }: Variant, into: LuckMeter): void {
    if (ledger.hashes.has(hash)) {
      state.known++
      return
    }
    ledger.hashes.add(hash)
    const score = scorer.score(rule, span)
    const { trades, pnl, paid, days } = score
    const print = printOf(trades, pnl, paid)
    fresh.push({ hash, print })
    state.scored++
    const isCopy = trades === 0 || ledger.prints.has(print)
    const { net, t } = isCopy ? { net: 0, t: 0 } : strengthOf(score)
    cover(state.coverage, regionOf(rule), { tried: 1, best: t })
    if (isCopy) {
      state.copies++
      return
    }
    ledger.prints.add(print)
    // Too thin to pass whatever it made, so it cannot win by luck and no way to trade it is tried. In a drawing a few trades on a few days can look endlessly good.
    if (!isThick({ trades, days })) return
    into.add(score)
    const worst = state.kept.at(-1)
    if (!(t > 0) || (state.kept.length >= MOST_KEPT && t <= (worst?.t ?? 0)))
      return
    const at = state.kept.findIndex((one) => one.t < t)
    state.kept.splice(at < 0 ? state.kept.length : at, 0, {
      ...{ rule, hash, net, t, trades, days, pnl },
    })
    if (state.kept.length > MOST_KEPT) state.kept.pop()
  }

  function scoreConditions(): void {
    const some = variants.slice(
      state.next,
      Math.min(state.to, state.next + AT_ONCE)
    )
    for (const one of some) count(one, meter)
    state.next += some.length
    if (state.next < state.to) return
    state.best = state.kept
      .slice(0, lane.waysFor)
      .map(({ rule, hash }) => ({ rule, hash }))
    state.stage = "ways"
  }

  function scoreWays(): void {
    const one = state.best[state.nextWay]
    if (!one) {
      state.stage = "sift"
      return
    }
    plainMeter.add(scorer.score(one.rule, span))
    for (const other of inEveryWay(one, lane)) count(other, waysMeter)
    state.nextWay++
  }

  /** The rules above the bar that were looked at with their neighbours so far. Begun again when a round is taken up in the middle of it. */
  const ranked: (Kept & { broad: number; smooth: number; bought: Bits })[] = []
  let good: Kept[] | null = null
  /** The bar, and then the rules that stand for the groups above it: broad areas before single peaks. */
  function sift(): void {
    const bar = (state.bar ??= barOf(luckOf(), input.triesBefore))
    good ??= state.kept.filter((one) => isScoredWell(one, bar))
    const some = good.slice(ranked.length, MOST_SIFTED).slice(0, SIFTED_AT_ONCE)
    for (const one of some) ranked.push(withNeighbours(one))
    if (some.length > 0) return
    state.passed = good.length
    for (const { rule } of good)
      cover(state.coverage, regionOf(rule), { passed: 1 })
    stand()
  }

  /**
   * The neighbours are scored to doubt a rule and for nothing else: none of them is kept or
   * sent on, so looking at them gives luck no further try, and they are not counted.
   */
  function withNeighbours(one: Kept): (typeof ranked)[number] {
    const around = neighboursOf(one.rule, places).map(({ rule }) =>
      strengthOf(scorer.score(rule, span))
    )
    const near = around.filter(({ net }) => net > 0).length
    const mean = around.reduce((sum, { t }) => sum + t, 0) / around.length
    return {
      ...one,
      broad: around.length === 0 ? 1 : near / around.length,
      smooth: around.length === 0 ? one.t : Math.min(one.t, mean),
      bought: boughtBits(looks, scorer.trades(one.rule, span)),
    }
  }

  function stand(): void {
    // A rule whose orders wait stands for nobody while one is there that can be replayed.
    const waits = ({ rule }: { rule: SearchRule }): number =>
      rule.order.kind === "wait" ? 1 : 0
    // Near-copies make the same trades, and only one that a bot can trade gets a paper bot. Each has passed the bar by itself.
    const isSpare = ({ rule }: { rule: SearchRule }): number =>
      typeof toRule(rule) === "string" ? 1 : 0
    const groups = groupsOf(
      ranked
        .map((one) => ({ ...one, spare: isSpare(one) }))
        .toSorted(
          (a, b) =>
            waits(a) - waits(b) || a.spare - b.spare || b.smooth - a.smooth
        )
    )
    // A single peak at the head of a group does not speak against the broad area beside it.
    const broad = groups.flatMap((group) => {
      const first = group.find((one) => one.broad >= BROAD)
      return first ? [{ first, size: group.length }] : []
    })
    const standing = broad.filter(({ first }) => waits(first) === 0)
    state.needBooks = broad.length - standing.length
    const byHash = new Map(standing.map((one) => [one.first.hash, one]))
    // Those with a place are the ones that add most to what the bots trade.
    const taken = chosen(
      standing.map(({ first }) => ({
        hash: first.hash,
        track: trackFor(first.rule),
      })),
      knownTracks(),
      MOST_REPLAYS
    )
    state.stands = taken.flatMap(({ one: { hash } }) => {
      const one = byHash.get(hash)
      if (!one) return []
      const { rule, net, t, trades, days, pnl, broad } = one.first
      return [{ rule, hash, net, t, trades, days, pnl, broad, group: one.size }]
    })
    state.stage = "replay"
  }

  const trackFor = (rule: SearchRule): Track =>
    trackOf(looks, scorer.trades(rule, span))
  let tracks: Track[] | null = null
  const knownTracks = (): Track[] =>
    (tracks ??= plan.known.map(({ rule }) => trackFor(rule)))

  function replay(): void {
    const one = state.stands[state.replays.length]
    if (!one) {
      givePlaces()
      state.stage = "check"
      return
    }
    const result = confirmed(looks, scorer, one.rule, span)
    state.replays.push({
      hash: one.hash,
      result,
      problem: replayProblem(result, one),
    })
  }

  /** Who is checked is decided before the first check is made, by search days alone. */
  function givePlaces(): void {
    const before = input.checkedBefore.map((rule) =>
      boughtBits(looks, scorer.trades(rule, span))
    )
    const passed = state.stands.flatMap((one, at) => {
      if (state.replays[at]?.problem !== null) return []
      const track = trackFor(one.rule)
      const isSeen = before.some(
        (bought) => overlapOf(bought, track.bought) >= COPY_SHARE
      )
      return isSeen ? [] : [{ hash: one.hash, track }]
    })
    const left = MOST_CHECKS_EVER - input.checkedBefore.length
    state.toCheck = chosen(
      passed,
      knownTracks(),
      Math.max(0, Math.min(MOST_CHECKS, left))
    ).map(({ one, adds }) => ({ hash: one.hash, adds }))
  }

  async function checkOne(): Promise<void> {
    const next = state.toCheck[state.checks.length]
    const one = state.stands.find(({ hash }) => hash === next?.hash)
    if (!next || !one) {
      state.stage = "done"
      return
    }
    check ??= await input.openCheck()
    const days = spanOf(check.looks)
    const plain = summarize(
      replayed(check.looks, check.scorer, one.rule, days, false)
    )
    const late = summarize(
      replayed(check.looks, check.scorer, one.rule, days, true)
    )
    const together = state.toCheck.length
    const mine = trackFor(one.rule)
    const others = state.toCheck.flatMap(({ hash }) => {
      const other = state.stands.find((stand) => stand.hash === hash)
      return other && hash !== one.hash
        ? [{ name: hash, track: trackFor(other.rule) }]
        : []
    })
    const known = plan.known.map(({ name }, at) => ({
      name,
      track: knownTracks()[at] ?? mine,
    }))
    state.checks.push({
      ...next,
      together,
      plain,
      late,
      problem: checkProblem(plain, late, together),
      pairs: [...known, ...others].map(({ name, track }) => ({
        name,
        figures: pairOf(mine, track),
      })),
    })
  }

  const luckOf = (): Pick<RoundState, keyof RoundLuck> => ({
    maxima: meter.maxima(),
    plainMaxima: plainMeter.maxima(),
    waysMaxima: waysMeter.maxima(),
  })

  return {
    state: () => ({ ...state, ...luckOf() }),
    async step() {
      switch (state.stage) {
        case "conditions":
          scoreConditions()
          break
        case "ways":
          scoreWays()
          break
        case "sift":
          sift()
          break
        case "replay":
          replay()
          break
        case "check":
          await checkOne()
          break
        case "done":
          break
      }
      return state.stage !== "done"
    },
    takeScored() {
      const scored = fresh
      fresh = []
      return scored
    },
  }
}

/** The rules of a round that passed everything, the one that adds most first. */
export const survivorsOf = ({
  checks,
  stands,
}: RoundState): (Stands & {
  check: CheckResult
})[] =>
  checks.flatMap((check) => {
    const one = stands.find(({ hash }) => hash === check.hash)
    return one && check.problem === null ? [{ ...one, check }] : []
  })

/** Whether a stored round is about the rules that its hashes name. A rule that reads otherwise today was stored by another version. */
export const isSound = ({ stands, kept }: RoundState): boolean =>
  [...stands, ...kept].every(({ rule, hash }) => searchHash(rule) === hash)
