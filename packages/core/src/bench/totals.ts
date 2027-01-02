/** What stands above the list of the bench: how many legs are in each state, and how many made money beyond what chance explains. */
import {
  BENCH_STATES,
  type BenchSource,
  type BenchState,
  canBeCounted,
} from "./states"

/** What arrived of a leg on one kind of money. All in the same unit: the average of one contract after fees, and how far that can be off. */
export interface BenchArrived {
  trades: number
  days: number
  net: number
  margin: number
}

export interface BenchLegCounted {
  state: BenchState
  /** Null where no bot on that side traded it. */
  arrived: Readonly<Record<"paper" | "real", BenchArrived | null>>
}

/** The legs with trades on one kind of money, and those of them whose average stays above zero at the low end of its margin. */
export interface BenchProof {
  traded: number
  aboveZero: number
  /** How many of them would stand above zero by luck alone, if none had an edge: `benchLuck`. */
  byLuck: number
}

/** A count is null where a source that could not be read may hold more or other legs. */
export interface BenchTotals {
  legs: number | null
  states: Record<BenchState, number | null>
  /** Paper and real money are never added up: many bots make the same trade. */
  arrived: Record<"paper" | "real", BenchProof | null>
}

export const isAboveZero = ({
  net,
  margin,
}: Pick<BenchArrived, "net" | "margin">): boolean => net - margin > 0

/**
 * The chance that a leg without any edge stands above zero (`isAboveZero`). Its margin is as
 * wide as holds 95 of 100 averages (`errorsFor95`), and of the other five, half lie above.
 */
export const ABOVE_BY_LUCK = 0.025

/**
 * How many of these legs would stand above zero by luck alone, on average. One day has a
 * margin that no average passes (`summarizeDays`), so a leg counts from its second day on.
 * That legs make the same trades does not change the average, only how far it can be off.
 */
export const benchLuck = (traded: readonly Pick<BenchArrived, "days">[]) =>
  Math.round(
    traded.filter(({ days }) => days >= 2).length * ABOVE_BY_LUCK * 1_000
  ) / 1_000

/** @param unread What could not be read: what rests on it is null. */
export function benchTotals(
  legs: readonly BenchLegCounted[],
  unread: readonly BenchSource[]
): BenchTotals {
  const proofOf = (side: "paper" | "real"): BenchProof | null => {
    if (unread.includes("trades")) return null
    const traded = legs.flatMap(({ arrived }) => arrived[side] ?? [])
    return {
      traded: traded.length,
      aboveZero: traded.filter(isAboveZero).length,
      byLuck: benchLuck(traded),
    }
  }
  const count = (state: BenchState): number | null =>
    canBeCounted(state, unread)
      ? legs.filter((leg) => leg.state === state).length
      : null
  return {
    // Every source can know of a leg that no other one names.
    legs: unread.length === 0 ? legs.length : null,
    states: {
      live: count("live"),
      resting: count("resting"),
      ready: count("ready"),
      candidate: count("candidate"),
      paper: count("paper"),
      retired: count("retired"),
      idle: count("idle"),
    },
    arrived: { paper: proofOf("paper"), real: proofOf("real") },
  }
}

/** The legs that are furthest first. Those in one state keep their order. */
export const furthestFirst = <Leg extends Pick<BenchLegCounted, "state">>(
  legs: readonly Leg[]
): Leg[] =>
  [...legs].sort(
    (one, other) =>
      BENCH_STATES.indexOf(one.state) - BENCH_STATES.indexOf(other.state)
  )
