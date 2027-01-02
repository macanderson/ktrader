/** Stand-in data of the bench, for `?practice`. Every strategy, bot and number here is made up, and the real rule gives each its state. */
import { type BenchBot, benchBotNote } from "@ktrader/core/bench/bots"
import {
  type BenchEvidence,
  benchLegState,
} from "@ktrader/core/bench/leg-state"
import { sharePercent, stakePercent } from "@ktrader/core/bench/stake"
import { benchTotals, furthestFirst } from "@ktrader/core/bench/totals"

import type {
  BenchLegTold,
  BenchMade,
  StrategyBench,
} from "@/server/capabilities/bench"
import type { BenchMoveTold } from "@/server/capabilities/bench-moves"

const SERIES = [
  ["SAMPLE-A", "Sample coin A"],
  ["SAMPLE-B", "Sample coin B"],
  ["SAMPLE-C", "Sample coin C"],
] as const

const made = (
  trades: number,
  days: number,
  each: number,
  margin: number | null
): BenchMade => ({
  ...{ trades, days },
  centsAContractAfterFees: each,
  plusOrMinusCents: margin,
})

const bot = (
  name: string,
  side: "paper" | "real",
  now: number | null,
  more: Partial<BenchBot> = {}
): BenchBot => ({
  ...{ id: name.toLowerCase(), name, side, isOn: true, isRunning: true },
  stake: {
    ...{ now, began: 1 },
    why: now === null ? null : "Made up: the stake follows its results.",
  },
  report: { how: "reports", last: "Dec 30, 9:05 AM New York time" },
  ...more,
})

const NOTHING: BenchEvidence = { bots: [], candidate: null, givenUp: null }

/** When the made-up log began. */
const BEGAN = "2026-12-28T09:35:00.000Z"

const leg = (
  name: string,
  on: 0 | 1 | 2 | null,
  evidence: Partial<BenchEvidence>,
  shown: Partial<Pick<BenchLegTold, "expected" | "arrived">> = {}
): BenchLegTold => {
  const moved = MOVES.find(
    (move) => move.name === name && move.contracts === on
  )
  const whole = { ...NOTHING, ...evidence }
  const [series, contracts] = on === null ? [null, null] : SERIES[on]
  return {
    ...{ ref: null, version: null, name, series, contracts },
    ...benchLegState(whole, []),
    since:
      on === null
        ? null
        : { at: moved?.at ?? BEGAN, isFirstSeen: moved === undefined },
    whyNoSince: null,
    bots: whole.bots.map((one) => ({
      ...{ id: one.id, name: one.name, money: one.side },
      ...{ isOn: one.isOn, isRunning: one.isRunning },
      stakePercent: stakePercent(one.stake),
      stakeBeganAtPercent: sharePercent(one.stake.began),
      whyTheStake: one.stake.why,
      note: benchBotNote(one),
    })),
    expected: null,
    arrived: { paper: null, real: null },
    ...shown,
  }
}

const test = (each: number, margin: number, tradesADay: number) => ({
  ...made(tradesADay * 30, 30, each, margin),
  ...{ from: "nightly_test" as const, tradesADay },
})

/** The newest first. Each leg stands where its last one went: `practiceBench`. */
const MOVES: readonly (Pick<BenchMoveTold, "at" | "name" | "from"> & {
  contracts: 0 | 1 | 2
  numbers?: BenchMoveTold["numbers"]
})[] = [
  {
    ...{ at: "2026-12-30T13:35:00.000Z", name: "Sample momentum 2" },
    ...{ contracts: 1, from: "live" },
    numbers: {
      stakePercent: 5,
      stakeBeganAtPercent: 100,
      restsBelowPercent: 10,
    },
  },
  {
    ...{ at: "2026-12-29T19:35:00.000Z", name: "Sample late buy 1" },
    ...{ contracts: 0, from: "candidate" },
    numbers: { wealth: 50, needs: 40 },
  },
  {
    ...{ at: "2026-12-29T09:35:00.000Z", name: "Sample quiet hour 3" },
    ...{ contracts: 1, from: "paper" },
    numbers: { wealth: 1, needs: 120 },
  },
]

const LEGS: readonly BenchLegTold[] = [
  leg(
    "Sample momentum 2",
    0,
    { bots: [bot("Sample one", "real", 1), bot("Sample paper", "paper", 1)] },
    {
      expected: test(1.5, 0.9, 20),
      arrived: { paper: made(300, 15, 1.1, 0.7), real: made(60, 6, 0.4, 2) },
    }
  ),
  leg(
    "Sample momentum 2",
    1,
    { bots: [bot("Sample two", "real", 0.05)] },
    {
      expected: test(1.2, 1, 10),
      arrived: { paper: null, real: made(90, 9, -2, 1.5) },
    }
  ),
  leg(
    "Sample late buy 1",
    0,
    {
      candidate: {
        ...{ place: 1, standing: "earned", wealth: 50, needs: 40, why: null },
      },
      bots: [bot("Sample paper", "paper", 1)],
    },
    {
      expected: test(0.8, 0.5, 40),
      arrived: { paper: made(500, 12, 0.9, 0.6), real: null },
    }
  ),
  leg(
    "Sample late buy 1",
    2,
    {
      candidate: {
        ...{ place: 2, standing: "running", wealth: 2.5, needs: 80 },
        why: null,
      },
    },
    { expected: test(0.6, 0.8, 30) }
  ),
  leg("Sample quiet hour 3", 1, {
    candidate: {
      ...{ place: 3, standing: "not_met", wealth: 1, needs: 120, why: null },
    },
  }),
  ...([0, 1, 2] as const).map((on) =>
    leg(
      "Sample spread 1",
      on,
      { bots: [bot("Sample paper", "paper", on === 2 ? null : 1)] },
      {
        arrived: {
          paper:
            on === 2 ? null : made(40 * (on + 1), on + 1, 0.3, on ? 1 : null),
          real: null,
        },
      }
    )
  ),
  leg("Sample momentum 1", null, {
    givenUp: { how: "withdrawn", why: "Made up: version 2 took its place." },
  }),
  ...[1, 2, 3].map((n) => leg(`Sample reversal ${n.toString()}`, null, {})),
]

const practiceMoves = (): BenchMoveTold[] =>
  MOVES.flatMap(({ contracts: on, ...move }) => {
    const [series, contracts] = SERIES[on]
    const its = LEGS.find(
      (one) => one.name === move.name && one.series === series
    )
    if (!its) return []
    const { state: to, because, bots } = its
    return [
      {
        ...{ numbers: {}, ...move, ref: null, version: null },
        ...{ series, contracts, to, condition: because.condition },
        ...{ why: because.text, candidate: null, experiment: null },
        ...{ bots: bots.map(({ id }) => id), by: "practice" },
      },
    ]
  })

export const practiceBench = (): StrategyBench => {
  const legs = furthestFirst(LEGS)
  const counted = (one: BenchMade | null) =>
    one && {
      ...{ trades: one.trades, days: one.days },
      ...{ net: one.centsAContractAfterFees },
      margin: one.plusOrMinusCents ?? Infinity,
    }
  return {
    problems: [],
    unread: [],
    experiments: { planned: 4, running: 1 },
    totals: benchTotals(
      legs.map(({ state, arrived: { paper, real } }) => ({
        state,
        arrived: { paper: counted(paper), real: counted(real) },
      })),
      []
    ),
    series: SERIES.map(([series]) => series),
    found: legs.length,
    legs,
    ...{ moves: practiceMoves(), movesNote: null },
  }
}
