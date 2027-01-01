/**
 * What the judge may open, and how: the days of a candidate through the one reader of history, the rows of its
 * variables, and the process that its program runs in. Nothing here says anything about a result.
 */
import type { MarketBars } from "@ktrader/core/backtest"
import type { FreezeLine, JudgeLine } from "@ktrader/core/factory/book"
import { seriesOf } from "@ktrader/core/factory/program"
import type { ToldValues } from "@ktrader/core/factory/program"
import { sealProblem, sealedDays } from "@ktrader/core/factory/sealed"
import type { Seal } from "@ktrader/core/factory/sealed"
import { marketsWith } from "@ktrader/core/pricing/nightly"
import { unpackBars } from "@ktrader/db/bars"

import type { BacktestHistory } from "../jobs/backtest-history"
import { startProcess } from "./process"
import type { ProcessSettings } from "./process"

export const DAY = 86_400_000

/** How a frozen program is started on this machine. */
export type Start = Pick<ProcessSettings, "command" | "cwd">

export interface JudgeSetup {
  history: BacktestHistory
  /** The dataset of each series. */
  datasets: Readonly<Record<string, string>>
  /** The ledger, the oldest line first. */
  lines: readonly JudgeLine[]
  seals: readonly Seal[]
  /** The tests whose result is there: `Seal.test`. */
  hasRun: readonly string[]
  /** Every program of the ledger, by the id of its freeze. */
  programs: Readonly<Record<string, Start>>
  /** Rows of the registry's variables, for programs that name some. */
  values?: readonly ToldValues[]
  /**
   * Shuts a program off from the network and from what an earlier start left: `ProcessSettings.wrap`. In it
   * `{id}` is the program's id, and `{seconds}` how long it may run.
   */
  wrap?: readonly string[]
  /** For one program on one day. */
  secondsPerDay: number
  /** What the numbers are locked with. Null only for a replay: then they stay open. */
  numbersKey: string | null
  /** Days from this moment on are held back, and no replay opens one. */
  heldFrom: number
  /** `FIRST_READING_ADMITS`. */
  admits: boolean
  /** The Kelly share that growth is counted at: the owner's setting. */
  share: number
  now: number
  /** The commit of this judge. */
  judge: string
}

const dayOf = (ts: number): number => Math.floor(ts / DAY) * DAY
const nameOf = (day: number): string =>
  new Date(day).toISOString().slice(0, "2026-01-01".length)

/** Whether it is a whole UTC day whose last results are known. */
export const hasEnded = (day: number, now: number, waitMs: number): boolean =>
  day === dayOf(day) && day + DAY + waitMs <= now

/** The markets of these series that opened on these days. Nothing sealed is opened, and nothing sealed comes back. */
export async function readMarkets(
  {
    history,
    datasets,
    seals,
    hasRun,
  }: Pick<JudgeSetup, "history" | "datasets" | "seals" | "hasRun">,
  series: readonly string[],
  days: readonly number[]
): Promise<MarketBars[]> {
  const ran = new Set(hasRun)
  const shut = sealedDays(series, days, seals, ran)
  if (shut !== null) throw new Error(shut)
  const asked = new Set(days)
  const found: MarketBars[] = []
  for (const name of series) {
    const id = datasets[name]
    const dataset = id === undefined ? null : await history.dataset(id)
    if (!dataset) throw new Error(`There are no saved days of ${name}.`)
    const { shards, emptyDays = [] } = dataset.whole
    const before = found.length
    for (const shard of shards) {
      if (!days.some((day) => shard.from < day + DAY && shard.to > day))
        continue
      // A shard can reach past its day into one that is shut.
      const around = [dayOf(shard.from), dayOf(shard.to - 1)]
      const closed = sealedDays([name], around, seals, ran)
      if (closed !== null) throw new Error(closed)
      const body = await history.day(dataset.whole, shard)
      if (!body) throw new Error(`A day of ${name} is gone or damaged.`)
      found.push(
        ...unpackBars(body).filter(
          (one) => seriesOf(one.ticker) === name && asked.has(dayOf(one.openTs))
        )
      )
    }
    const there = new Set(found.slice(before).map((one) => dayOf(one.openTs)))
    // On some days no such market is made. Any other day that is missing may have been a bad one.
    const isNone = (day: number): boolean =>
      emptyDays.some(
        ({ from, to, missingEvents, isUnread }) =>
          missingEvents === 0 && !isUnread && from <= day && day < to
      )
    for (const day of days)
      if (!there.has(day) && !isNone(day))
        throw new Error(
          `There are no saved markets of ${name} on ${nameOf(day)}.`
        )
  }
  const problem = sealProblem(found, seals, ran)
  if (problem !== null) throw new Error(problem)
  return found
}

export interface Days {
  trades: MarketBars[]
  reads: MarketBars[]
  values: ToldValues[]
}

/**
 * The rows of variables of a JSONL text. One of a sealed market goes before anybody looks at it. The moment of a
 * row stands for its market, and `daysFor` asks the market itself.
 */
export function valuesIn(
  text: string,
  { seals, hasRun }: Pick<JudgeSetup, "seals" | "hasRun">
): ToldValues[] {
  const ran = new Set(hasRun)
  return text.split("\n").flatMap((line) => {
    if (line === "") return []
    const row = JSON.parse(line) as ToldValues
    const { ticker, ts } = row
    // A row of the very moment that the seal begins is shut.
    const market = { ticker, openTs: ts, closeTs: ts + 1 }
    return sealProblem([market], seals, ran) === null ? [row] : []
  })
}

/** The variable of this candidate that nobody has recorded. Null when all are there. */
export const unrecorded = (
  { values = [] }: Pick<JudgeSetup, "values">,
  { variables }: Pick<FreezeLine, "variables">
): string | null =>
  variables.find(
    (name) => !values.some((row) => (row.values[name] ?? null) !== null)
  ) ?? null

/** The days that it hears, its warm days first. */
const allDays = (warmDays: number, days: readonly number[]): number[] => {
  const first = Math.min(...days)
  return [
    ...Array.from({ length: warmDays }, (_, n) => first - (warmDays - n) * DAY),
    ...days,
  ]
}

/** Why a day that it would hear is shut, before one is opened. Null when none is. */
export const sealedFor = (
  { seals, hasRun }: Pick<JudgeSetup, "seals" | "hasRun">,
  { trades, reads, warmDays }: FreezeLine,
  days: readonly number[]
): string | null =>
  sealedDays(
    [...trades, ...reads],
    allDays(warmDays, days),
    seals,
    new Set(hasRun)
  )

/** Everything that the candidate hears on these days and on its warm days before them. */
export async function daysFor(
  setup: JudgeSetup,
  { trades, reads, variables, numbers, warmDays }: FreezeLine,
  days: readonly number[]
): Promise<Days> {
  const all = allDays(warmDays, days)
  const read = async (series: readonly string[]): Promise<MarketBars[]> =>
    marketsWith(numbers ?? undefined, await readMarkets(setup, series, all))
  const found = { trades: await read(trades), reads: await read(reads) }
  // Rows of other markets are none of its business, and one of them may be sealed.
  const own = new Set(
    [...found.trades, ...found.reads].map(({ ticker }) => ticker)
  )
  const values = (variables.length > 0 ? (setup.values ?? []) : [])
    .filter(({ ticker }) => own.has(ticker))
    .map((row) => ({
      ...row,
      values: Object.fromEntries(
        variables.map((name) => [name, row.values[name] ?? null])
      ),
    }))
  return { ...found, values }
}

/** How a program starts for this many days. */
export function startOf(
  setup: JudgeSetup,
  { id, warmDays }: Pick<FreezeLine, "id" | "warmDays">,
  days: number
): ProcessSettings {
  const program = setup.programs[id]
  if (!program) throw new Error(`The files of ${id} are not here.`)
  const seconds = Math.ceil(setup.secondsPerDay * (days + warmDays))
  const wrap = setup.wrap?.map((word) =>
    // A container can then be given the folder of this program and of no other.
    word.replaceAll("{id}", id).replaceAll("{seconds}", seconds.toString())
  )
  return { ...program, wrap, seconds }
}

/** Answers every line with no order. */
const KNOWN = ["sh", "-c", "while read -r _; do echo '[]'; done"]

/** Throws when this machine cannot run a program that is known to work. Otherwise a candidate would be broken by it. */
export function checkMachine(
  setup: JudgeSetup,
  frozen: Pick<FreezeLine, "id" | "warmDays">
): void {
  const known = startProcess({ ...startOf(setup, frozen, 1), command: KNOWN })
  try {
    const answer: unknown = known.decide({
      ts: 0,
      ticker: "",
      isBarEnd: true,
      position: { ticker: "", qty: 0, cost: 0, realized: 0, fees: 0 },
      orders: [],
    })
    if (!Array.isArray(answer)) throw new Error()
  } catch {
    throw new Error(
      "This machine cannot run a program that is known to work. Nothing was opened."
    )
  } finally {
    known.end?.()
  }
}
