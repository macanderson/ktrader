/**
 * The judge at work: takes a job, reads the days through the one reader of history (`backtestHistory`),
 * and gives back the line for the ledger. `cli.ts` is its door, and the runner of the private repository
 * the only one who calls it for a real reading.
 *
 * The order is the point: the ledger and the seals are asked before a day is opened, the numbers can be
 * locked before there are any, and the question of the family is settled before a word is said.
 */
import type { MarketBars } from "@ktrader/core/backtest"
import { readBatch } from "@ktrader/core/factory/batch"
import {
  bookOf,
  readersOn,
  readingProblem,
  triesOn,
} from "@ktrader/core/factory/book"
import type {
  BookSettings,
  ForwardLine,
  FreezeLine,
  JudgeLine,
  ReadingLine,
  RefusedLine,
} from "@ktrader/core/factory/book"
import { judgeForward } from "@ktrader/core/factory/forward"
import type { ForwardCandidate } from "@ktrader/core/factory/forward"
import {
  ProgramError,
  runProgram,
  seriesOf,
} from "@ktrader/core/factory/program"
import type { ProgramRun, ToldValues } from "@ktrader/core/factory/program"
import { couldSee, isFamily, momentsOf } from "@ktrader/core/factory/reading"
import { sealProblem, sealedDays } from "@ktrader/core/factory/sealed"
import type { Seal } from "@ktrader/core/factory/sealed"
import {
  ACCEPTED_FALSE,
  PROGRAM_BATCH,
  PROGRAM_JUDGE_FORM,
} from "@ktrader/core/factory/settings"
import { marketsWith } from "@ktrader/core/pricing/nightly"
import { BOT_REACTION } from "@ktrader/core/rule"
import { unpackBars } from "@ktrader/db/bars"

import { RESULT_WAIT_MS } from "../bars"
import type { BacktestHistory } from "../jobs/backtest-history"
import { sealNumbers } from "./numbers-seal"
import { startProcess } from "./process"
import type { ProcessSettings } from "./process"

const DAY = 86_400_000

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
  /** Shuts a program off from the network and from what an earlier start left: `ProcessSettings.wrap`. `{id}` in it is the program's. */
  wrap?: readonly string[]
  /** For one program on one stretch of days. */
  seconds: number
  /** What the numbers are locked with. Null only for a replay of days that everybody knows: then they stay open. */
  numbersKey: string | null
  isReplay: boolean
  /** The Kelly share that growth is counted at: the owner's setting. */
  share: number
  now: number
  /** The commit of this judge. */
  judge: string
}

const BOOK: BookSettings = { form: PROGRAM_JUDGE_FORM, ...PROGRAM_BATCH }
/** What all candidates of a batch share, because the batch has one set of days. */
const ALIKE = ["trades", "reads", "variables", "numbers", "warmDays"] as const

const dayOf = (ts: number): number => Math.floor(ts / DAY) * DAY
const nameOf = (day: number): string =>
  new Date(day).toISOString().slice(0, "2026-01-01".length)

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

/** What a real reading may not go without. A replay of days that everybody knows has nothing to hide. */
function refuseUnsafe({ numbersKey, wrap = [], isReplay }: JudgeSetup): void {
  if (isReplay) return
  if (numbersKey === null)
    throw new Error(
      "There is no key to lock the numbers with, so nothing is read."
    )
  if (wrap.length === 0)
    throw new Error(
      "The programs are not shut off from the network and from each other, so nothing is read."
    )
}

const frozenOf = (lines: readonly JudgeLine[], id: string): FreezeLine => {
  const one = bookOf(lines, BOOK).candidates.get(id)
  if (!one) throw new Error(`${id} was never frozen.`)
  return one.frozen
}

function valuesFor(
  { values = [] }: Pick<JudgeSetup, "values">,
  { variables }: Pick<FreezeLine, "variables">
): ToldValues[] {
  const told = values.map((row) => ({
    ...row,
    values: Object.fromEntries(
      variables.map((name) => [name, row.values[name] ?? null])
    ),
  }))
  for (const name of variables)
    if (!values.some((row) => name in row.values))
      throw new Error(`No row has the variable ${name}.`)
  return variables.length > 0 ? told : []
}

interface Days {
  trades: MarketBars[]
  reads: MarketBars[]
}

async function daysFor(
  setup: JudgeSetup,
  { trades, reads, numbers, warmDays }: FreezeLine,
  days: readonly number[]
): Promise<Days> {
  const first = Math.min(...days)
  const all = [
    ...Array.from({ length: warmDays }, (_, n) => first - (warmDays - n) * DAY),
    ...days,
  ]
  const read = async (series: readonly string[]): Promise<MarketBars[]> =>
    marketsWith(numbers ?? undefined, await readMarkets(setup, series, all))
  return { trades: await read(trades), reads: await read(reads) }
}

const startOf = (setup: JudgeSetup, id: string): ProcessSettings => {
  const program = setup.programs[id]
  if (!program) throw new Error(`The files of ${id} are not here.`)
  // A container can then be given the folder of this program and of no other.
  const wrap = setup.wrap?.map((word) => word.replaceAll("{id}", id))
  return { ...program, wrap, seconds: setup.seconds }
}

function runOn(setup: JudgeSetup, frozen: FreezeLine, days: Days): ProgramRun {
  return runProgram(startProcess(startOf(setup, frozen.id)), {
    ...days,
    values: valuesFor(setup, frozen),
    delayMs: BOT_REACTION.delayMs,
    resultWaitMs: RESULT_WAIT_MS,
    orders: frozen.orders,
  })
}

/** What a program does on open days. Its author may see all of it. */
export async function practice(
  setup: JudgeSetup,
  frozen: FreezeLine,
  days: readonly number[]
): Promise<ProgramRun> {
  const from = Math.min(...days)
  const found = await daysFor(setup, frozen, days)
  const opened = new Map(found.trades.map((one) => [one.ticker, one.openTs]))
  const run = runOn(setup, frozen, found)
  return {
    ...run,
    trades: run.trades.filter(
      ({ ticker }) => (opened.get(ticker) ?? 0) >= from
    ),
  }
}

/**
 * Whether the candidate is of the family of a program that read one of these days: both run on the days that
 * they share. Null when it is of nobody's. A program that breaks now has no moments to compare by.
 */
async function familyProblem(
  setup: JudgeSetup,
  one: FreezeLine,
  days: readonly number[],
  others: readonly { frozen: FreezeLine; days: readonly number[] }[]
): Promise<string | null> {
  const movesOn = async (
    frozen: FreezeLine,
    shared: readonly number[]
  ): Promise<Set<string>> => {
    try {
      return momentsOf((await practice(setup, frozen, shared)).trades)
    } catch (error) {
      if (error instanceof ProgramError) return new Set()
      throw error
    }
  }
  for (const { frozen: other, days: theirs } of others) {
    if (other.id === one.id) continue
    if (!other.trades.some((series) => one.trades.includes(series))) continue
    const shared = days.filter((day) => theirs.includes(day))
    if (shared.length === 0) continue
    const own = { key: one.key, moments: await movesOn(one, shared) }
    const its = { key: other.key, moments: await movesOn(other, shared) }
    if (isFamily(own, its)) return "One of its family reads one of these days."
  }
  return null
}

/**
 * One batch of first readings. A candidate that may not read gets a line that says why, and the rest are read.
 * What is thrown here opens nothing and says nothing: then there is no line at all.
 */
export async function readFirst(
  setup: JudgeSetup,
  ids: readonly string[],
  days: readonly number[],
  seed: number
): Promise<(ReadingLine | RefusedLine)[]> {
  const { lines, now, judge, numbersKey, share } = setup
  refuseUnsafe(setup)
  if (
    days.some((day) => day !== dayOf(day) || day + DAY + RESULT_WAIT_MS > now)
  )
    throw new Error("A day is a whole UTC day that has ended.")
  const head = { at: now, form: PROGRAM_JUDGE_FORM, judge }
  const refused: RefusedLine[] = []
  const taken: FreezeLine[] = []
  const settled = readersOn(lines, days, BOOK).map((reader) => {
    const id = reader.replace(/^doubted /, "")
    const read = lines.flatMap((line) =>
      line.kind === "reading" && line.results.some((one) => one.id === id)
        ? line.days
        : []
    )
    return { frozen: frozenOf(lines, id), days: read }
  })
  for (const id of new Set(ids)) {
    const why =
      readingProblem(lines, id, days, BOOK) ??
      (await familyProblem(setup, frozenOf(lines, id), days, [
        ...settled,
        ...taken.map((frozen) => ({ frozen, days })),
      ]))
    if (why === null) taken.push(frozenOf(lines, id))
    else refused.push({ ...head, kind: "refused", id, why })
  }
  const [first] = taken
  if (!first) return refused
  for (const one of taken)
    for (const part of ALIKE)
      if (JSON.stringify(one[part]) !== JSON.stringify(first[part]))
        throw new Error(
          `A batch reads the same days of the same markets, and ${part} is not alike. Give each its own batch.`
        )
  const found = await daysFor(setup, first, days)
  const earlier = triesOn(lines, days, 0)
  const read = readBatch({
    ...found,
    values: valuesFor(setup, first),
    candidates: taken.map(({ id, orders }) => ({
      id,
      orders,
      start: () => startProcess(startOf(setup, id)),
    })),
    reaction: BOT_REACTION,
    resultWaitMs: RESULT_WAIT_MS,
    from: Math.min(...days),
    days: days.length,
    earlier,
    ...PROGRAM_BATCH,
    share,
    seed,
    at: now,
  })
  const line: ReadingLine = {
    ...head,
    kind: "reading",
    days,
    tries: read.tries,
    results: taken.map(({ id, pace }) => ({
      id,
      word: read.words.get(id) ?? "broken",
      sees: couldSee((pace.trades / pace.days) * days.length),
    })),
    check: read.check,
    numbers:
      numbersKey === null
        ? read.numbers
        : sealNumbers(read.numbers, numbersKey),
  }
  return [...refused, line]
}

/**
 * The forward judge on all days since the admissions, up to and with `day`. Null when nobody is admitted.
 */
export async function readForward(
  setup: JudgeSetup,
  day: number
): Promise<ForwardLine | null> {
  const { lines, now, judge, numbersKey } = setup
  refuseUnsafe(setup)
  if (day !== dayOf(day) || day + DAY + RESULT_WAIT_MS > now)
    throw new Error("A day is a whole UTC day that has ended.")
  const stopped: string[] = []
  const candidates: ForwardCandidate[] = []
  for (const one of bookOf(lines, BOOK).candidates.values()) {
    const { frozen, place, admittedAt, isForward } = one
    if (place === null || admittedAt === null || !isForward) continue
    const first = dayOf(admittedAt)
    if (first > day) continue
    const days = Array.from(
      { length: (day - first) / DAY + 1 },
      (_, n) => first + n * DAY
    )
    const found = await daysFor(setup, frozen, days)
    try {
      const { trades } = runOn(setup, frozen, found)
      candidates.push({
        id: frozen.id,
        key: frozen.key,
        place,
        admittedAt,
        mostContracts: frozen.mostContracts,
        line: 0,
        markets: found.trades,
        trades,
      })
    } catch (error) {
      if (!(error instanceof ProgramError)) throw error
      stopped.push(frozen.id)
    }
  }
  if (candidates.length + stopped.length === 0) return null
  const judged = judgeForward(candidates, ACCEPTED_FALSE)
  const ended = judged.filter((one) => one.stopped !== null)
  return {
    at: now,
    form: PROGRAM_JUDGE_FORM,
    judge,
    kind: "forward",
    day,
    earned: judged.flatMap((one) =>
      one.earned && !one.stopped ? [one.entry] : []
    ),
    stopped: [...stopped, ...ended.map(({ entry }) => entry)],
    numbers: numbersKey === null ? judged : sealNumbers(judged, numbersKey),
  }
}
