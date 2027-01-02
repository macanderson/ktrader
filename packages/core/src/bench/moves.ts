/**
 * The log of moves of the bench: when a leg went from one state to another, and why. A state is
 * worked out at each read and stored nowhere (`leg-state.ts`), so somebody has to look and write
 * down what changed. `apps/web/server/bench-moves-job.ts` does once an hour, and the rows are in
 * `bench_moves` of `@ktrader/db`.
 *
 * - **A move is what two looks at the bench differ in.** `at` is the later look. The leg moved
 *   at some time in the hour before, and what came and went within it is in no row.
 * - **What is not known moves nothing** (`knownStanding`). A storage that does not answer makes
 *   a leg read as less than it is, and a row about that would never go away again.
 * - **A leg that flickers is logged each time**, such as one whose stake swings around the line
 *   where it rests. Waiting until a state has held for a while would make the log disagree with
 *   the bench, and a "since" that is too late or wrong. It cannot run away: one look writes one
 *   row for a leg at most.
 * - **Nothing is moved by hand.** A state follows from its evidence, so whoever wants another
 *   one changes the bot, the list of the judge or the version.
 */
import {
  type BenchEvidence,
  type BenchFact,
  benchLegState,
  type BenchStanding,
  highest,
  isLeftOpen,
  onMoneyOf,
} from "./leg-state"
import { isResting, restLine, sharePercent, stakePercent } from "./stake"
import type { BenchSource, BenchState } from "./states"

/** The numbers of the condition that decided. One that nobody said is left out, and is never 0. */
export interface BenchMoveNumbers {
  /** Of `live` and `resting`: the highest stake of its bots with real money, in percent of a whole one. */
  stakePercent?: number
  stakeBeganAtPercent?: number
  restsBelowPercent?: number
  /** Of `ready` and `candidate`: what a stake of 1 on its claim has become, and what it has to become. */
  wealth?: number
  needs?: number
}

/** One leg as the log names it. */
export interface BenchLegName {
  /** `bodyHash` of the rule. With the series it is the leg, whatever the version is called. */
  hash: string
  series: string
  /** "learned-odds@2". Null for a rule that is no version. */
  version: string | null
  name: string
  /** The experiment that its strategy came from. */
  experiment: string | null
}

export interface BenchMove extends BenchLegName {
  /** 1 for the first row of its leg, then one more each. */
  n: number
  /** Null for the first: somebody saw the leg there, and nobody knows since when it was. */
  from: BenchState | null
  to: BenchState
  at: number
  /** Who looked. */
  by: string
  condition: BenchFact["condition"]
  numbers: BenchMoveNumbers
  /** The condition as sentences, as the bench told it at that moment. */
  why: string
  /** Its place on the list of the judge, whatever decided. */
  candidate: number | null
  /** Ids of the bots that the condition is about. */
  bots: string[]
}

/** A leg as the bench reads it now. */
export interface BenchLegRead extends Omit<BenchLegName, "series"> {
  /** Null for a version without a leg. It stands nowhere, so it has no row. */
  series: string | null
  evidence: BenchEvidence
}

export const benchLegKey = ({
  hash,
  series,
}: Pick<BenchLegName, "hash" | "series">): string => `${hash} ${series}`

/** The newest row of every leg, by `benchLegKey`: where the log says that each leg stands. */
export function newestMoves(
  moves: readonly BenchMove[]
): Map<string, BenchMove> {
  const newest = new Map<string, BenchMove>()
  for (const move of moves) {
    const key = benchLegKey(move)
    if (move.n > (newest.get(key)?.n ?? 0)) newest.set(key, move)
  }
  return newest
}

/** Where the leg stands, or null when something that could say otherwise is not known. */
function knownStanding(
  evidence: BenchEvidence,
  unread: readonly BenchSource[],
  last: BenchState | null
): BenchStanding | null {
  const { bots, candidate } = evidence
  const standing = benchLegState(evidence, unread)
  const { state } = standing
  if (isLeftOpen(state, unread)) return null
  if (state === "live") {
    // A stake that no bot tells reads as live, and may rest.
    const its = onMoneyOf(bots)
    if (its.some(({ stake }) => stake.now !== null && !isResting(stake)))
      return standing
    // One whose run trades the leg and names no stake never will: some programs tell none. One
    // that has not said yet that its run trades the leg may tell a stake at the next look.
    const isNeverTold = its.some(
      ({ stake, isRunning }) => stake.now === null && isRunning
    )
    // And it is not enough to say that a stake that rested came back.
    return isNeverTold && last !== "resting" ? standing : null
  }
  if (bots.some(({ side, isOn }) => side === "real" && isOn === null))
    return null
  const isTrialTold =
    candidate?.standing !== "unknown" && candidate?.standing !== "withheld"
  return state === "candidate" && !isTrialTold ? null : standing
}

function numbersOf(
  state: BenchState,
  { bots, candidate }: BenchEvidence
): BenchMoveNumbers {
  const stake = highest(onMoneyOf(bots))?.stake
  if ((state === "live" || state === "resting") && stake !== undefined) {
    const now = stakePercent(stake)
    return {
      ...(now !== null && { stakePercent: now }),
      stakeBeganAtPercent: sharePercent(stake.began),
      restsBelowPercent: sharePercent(restLine(stake)),
    }
  }
  if ((state === "ready" || state === "candidate") && candidate !== null) {
    const { wealth, needs } = candidate
    return {
      ...(wealth !== null && { wealth }),
      ...(needs !== null && { needs }),
    }
  }
  return {}
}

function botsOf(state: BenchState, { bots }: BenchEvidence): string[] {
  const its =
    state === "live" || state === "resting"
      ? onMoneyOf(bots)
      : state === "paper"
        ? bots.filter(({ side }) => side === "paper")
        : []
  return its.map(({ id }) => id)
}

/**
 * What moved since the log was last written.
 *
 * @param newest `newestMoves` of the log, read before the bench was: two looks at once then
 *   make a row with the same `n`, and the database keeps one.
 * @param read The bench now. `unread`: what of it could not be read.
 * @param at When the bench had been read, and by whom.
 */
export function benchMovesSince(
  newest: ReadonlyMap<string, BenchMove>,
  read: {
    legs: readonly BenchLegRead[]
    unread: readonly BenchSource[]
  },
  { at, by }: Pick<BenchMove, "at" | "by">
): BenchMove[] {
  const moveOf = (
    { hash, series, version, name, experiment }: BenchLegName,
    evidence: BenchEvidence
  ): BenchMove[] => {
    const last = newest.get(benchLegKey({ hash, series }))
    const from = last?.to ?? null
    const standing = knownStanding(evidence, read.unread, from)
    if (standing === null || standing.state === from) return []
    const { state: to, because } = standing
    return [
      {
        ...{ hash, series, version, name, n: (last?.n ?? 0) + 1 },
        ...{ from, to, at, by, condition: because.condition },
        numbers: numbersOf(to, evidence),
        why: because.text,
        candidate: evidence.candidate?.place ?? null,
        experiment,
        bots: botsOf(to, evidence),
      },
    ]
  }

  const there = new Set<string>()
  const moves = read.legs.flatMap((leg) => {
    const { series } = leg
    if (series === null) return []
    there.add(benchLegKey({ hash: leg.hash, series }))
    return moveOf({ ...leg, series }, leg.evidence)
  })
  // Any source may be the only one that knows of a leg, so none is gone before all have answered.
  if (read.unread.length > 0) return moves
  // No bot has it, no judge has it, and nobody ever traded it. It stands where its version does.
  const gone = [...newest].flatMap(([key, last]) => {
    if (there.has(key)) return []
    const version = read.legs.find(({ hash }) => hash === last.hash)
    return moveOf(last, {
      bots: [],
      candidate: null,
      givenUp: version?.evidence.givenUp ?? null,
    })
  })
  return [...moves, ...gone]
}

/** The rows of one leg that somebody may not hear of yet: those from this moment on. */
export interface BenchMovesKept extends Pick<BenchLegName, "hash" | "series"> {
  from: number
}

/** Since when a leg stands where it does. */
export interface BenchSince {
  at: number
  /** The log has no row from before, so it may have stood there for longer. */
  isFirstSeen: boolean
}

/**
 * @param newest The newest row of the leg.
 * @param state Where the leg stands now. Null where the log does not say the same: the leg moved
 *   after the last look, or its state was not known then.
 */
export const benchSince = (
  newest: Pick<BenchMove, "from" | "to" | "at"> | undefined,
  state: BenchState
): BenchSince | null =>
  newest?.to === state
    ? { at: newest.at, isFirstSeen: newest.from === null }
    : null
