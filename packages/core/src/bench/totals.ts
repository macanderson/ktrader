/** What stands above the list of the bench: how many legs are in each state, and how many made money beyond what chance explains. */
import { BENCH_STATES, type BenchState } from "./leg-state"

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
}

export interface BenchTotals {
  legs: number
  states: Record<BenchState, number>
  /** Paper and real money are never added up: many bots make the same trade. */
  arrived: Record<"paper" | "real", BenchProof>
}

export const isAboveZero = ({
  net,
  margin,
}: Pick<BenchArrived, "net" | "margin">): boolean => net - margin > 0

export function benchTotals(legs: readonly BenchLegCounted[]): BenchTotals {
  const proofOf = (side: "paper" | "real"): BenchProof => {
    const traded = legs.flatMap(({ arrived }) => arrived[side] ?? [])
    return {
      traded: traded.length,
      aboveZero: traded.filter(isAboveZero).length,
    }
  }
  const count = (state: BenchState): number =>
    legs.filter((leg) => leg.state === state).length
  return {
    legs: legs.length,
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
