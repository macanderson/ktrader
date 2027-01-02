/** The states of a leg on the bench, what they are read from, and which of them one can count when a source could not be read. */

/** The furthest first: of several that hold, the first is the state (`leg-state.ts`). */
export const BENCH_STATES = [
  /** Trades real money. */
  "live",
  /** Trades real money with no stake worth naming, because its results took it away. */
  "resting",
  /** The judge of the candidates said yes. */
  "ready",
  /** Written down for the judge. Only markets that open later count. */
  "candidate",
  /** A paper bot trades it. */
  "paper",
  /** Given up, and no bot trades it. */
  "retired",
  /** None of these. */
  "idle",
] as const
export type BenchState = (typeof BENCH_STATES)[number]

/** What the bench is read from. Whoever reads names those that did not answer, so that what they hold is told as not known and never as zero. */
export const BENCH_SOURCES = [
  /** What every bot with real money was told to trade, and what it reports. */
  "real_bots",
  "paper_bots",
  /** The list of the candidates and their tests. */
  "judge",
  /** Which versions there are, and which of them were withdrawn, given up or deleted. */
  "versions",
  /** What bots bought and made. */
  "trades",
] as const
export type BenchSource = (typeof BENCH_SOURCES)[number]

/** The states with a count that the source could change: a leg that it knows more of moves up, out of one state and into another. */
const CHANGES: Readonly<Record<BenchSource, readonly BenchState[]>> = {
  real_bots: BENCH_STATES,
  paper_bots: ["paper", "retired", "idle"],
  judge: ["ready", "candidate", "paper", "retired", "idle"],
  versions: ["retired", "idle"],
  // A leg that no bot has any more and no judge ever had is known from its trades alone.
  trades: ["retired", "idle"],
}

export const canBeCounted = (
  state: BenchState,
  unread: readonly BenchSource[]
): boolean => !unread.some((source) => CHANGES[source].includes(state))
