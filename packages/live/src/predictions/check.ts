/**
 * Whether the log of predictions of one bot is what it has to be: one row for every decision, saved before the result,
 * and odds that come out the same when they are made again from the row. `cli.ts` runs it on a real bot.
 */
import {
  type PredictionRow,
  rebuildProblem,
} from "@ktrader/core/records/prediction-row"
import type { PredictionsRead, RunTurn } from "@ktrader/db"

/** A turn is written down when it is over: within this of its beginning. */
export const TURN_TOLD_MS = 2 * 60_000

/** Turns that never came to a look: the bot was off, or nobody saw them. There is nothing that they were decided by. */
const NO_LOOK: ReadonlySet<string> = new Set(["off", "not_seen"])

export interface Decisions {
  turns: readonly RunTurn[]
  /** The ids of the purchases that the bot sent off. */
  orders: readonly string[]
}

export interface PredictionsCheck {
  rows: number
  /** Turns with a look and purchases, and how many of each no row is about. */
  turns: number
  turnsWithoutRow: number
  orders: number
  ordersWithoutRow: number
  /** Rows with the name of another row. */
  twice: number
  /** Rows that were in the store only after their market had closed. */
  savedAfterClose: number
  /** Rows without the age of an input that has one. */
  withoutAge: number
  /** What the bot itself counted as missing. */
  lost: PredictionsRead["lost"]
  rebuilt: {
    tried: number
    same: number
    /** The inputs are not those that the hash is of. */
    hash: number
    /** Other odds than in the row. */
    odds: number
    /** Of a package, or of another version of the engine: nobody can make them again. */
    unknown: number
  }
}

/** So many of them, evenly from first to last. */
function spread<T>(all: readonly T[], most: number): T[] {
  const step = Math.max(1, all.length / most)
  return Array.from(
    { length: Math.min(most, all.length) },
    (_, n) => all[Math.floor(n * step)]
  ).filter((one) => one !== undefined)
}

const marketOf = ({
  runId,
  leg,
  ticker,
  outcome,
}: Pick<PredictionRow, "runId" | "leg" | "ticker" | "outcome">): string =>
  JSON.stringify([runId, leg, ticker, outcome])

/** Each turn takes the first row about it that no turn before it took, so that one row never stands for two. */
function withoutRow(
  turns: readonly RunTurn[],
  rows: readonly PredictionRow[]
): number {
  const free = new Map<string, number[]>()
  for (const row of rows)
    if (row.outcome !== null) {
      const name = marketOf(row)
      free.set(name, [...(free.get(name) ?? []), row.madeAt])
    }
  for (const times of free.values()) times.sort((a, b) => a - b)
  return turns
    .toSorted((a, b) => a.turn - b.turn)
    .filter((turn) => {
      const times = free.get(marketOf(turn)) ?? []
      const at = times.findIndex(
        (madeAt) => madeAt >= turn.turn && madeAt < turn.turn + TURN_TOLD_MS
      )
      if (at < 0) return true
      times.splice(at, 1)
      return false
    }).length
}

/** The inputs whose age is known wherever they are. */
const AGED = ["average_mean", "average_sd", "kalshi_bid", "kalshi_ask"] as const

export function checkPredictions(
  { rows: saved, lost }: PredictionsRead,
  { turns: all, orders }: Decisions,
  /** How many rows to make again. */
  most = 1_000
): PredictionsCheck {
  const rows = saved.map(({ row }) => row)
  const turns = all.filter(({ outcome }) => !NO_LOOK.has(outcome))
  const decided = new Set(rows.flatMap(({ decisionOf }) => decisionOf))
  const problems = rows.map((row) => rebuildProblem(row))
  // Those that nobody can make again are counted beside the others, and take no place of theirs.
  const tried = spread(
    problems.filter((one) => one !== "unknown"),
    most
  )
  const count = (kind: ReturnType<typeof rebuildProblem>): number =>
    tried.filter((one) => one === kind).length
  return {
    rows: rows.length,
    turns: turns.length,
    turnsWithoutRow: withoutRow(turns, rows),
    orders: orders.length,
    ordersWithoutRow: orders.filter((id) => !decided.has(id)).length,
    twice: rows.length - new Set(rows.map(({ id }) => id)).size,
    savedAfterClose: saved.filter(({ row, savedTs }) => savedTs >= row.closeTs)
      .length,
    withoutAge: rows.filter(({ inputs, ages }) =>
      AGED.some((name) => inputs[name] !== null && ages[name] === undefined)
    ).length,
    lost,
    rebuilt: {
      ...{ tried: tried.length, same: count(null) },
      ...{ hash: count("hash"), odds: count("odds") },
      unknown: problems.filter((one) => one === "unknown").length,
    },
  }
}

/** What is wrong, one sentence each. None when the log is whole and its odds can be made again. */
export function problemsOf(check: PredictionsCheck): string[] {
  const { rebuilt, lost } = check
  const wrong: [number, string][] = [
    [check.turnsWithoutRow, "turns have no row"],
    [check.ordersWithoutRow, "purchases have no row"],
    [check.twice, "rows are there twice"],
    [check.savedAfterClose, "rows were saved after their market had closed"],
    [check.withoutAge, "rows lack the age of an input"],
    [lost.lines, "rows were lost, as the bot counted them"],
    [lost.faults, "predictions could not be written down"],
    [rebuilt.hash, "rows have a hash of other inputs"],
    [rebuilt.odds, "rows give other odds when they are made again"],
  ]
  return wrong.flatMap(([count, what]) =>
    count > 0 ? `${count} ${what}.` : []
  )
}
