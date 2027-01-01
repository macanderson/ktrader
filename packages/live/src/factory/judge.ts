/**
 * The judge at work: takes the line that says what is read (`StartedLine`), reads the days through the one
 * reader of history (`judge-days.ts`), and gives back the lines for the ledger. `cli.ts` is its door, and the
 * runner of the private repository the only one who calls it for a real reading.
 *
 * The order is the point. The ledger says that days are opened before one is, so no end of this job is an
 * answer that nobody counts. The ledger and the seals are asked before a day is opened, and the numbers can be
 * locked before there are any. Whoever reads what one of its family has read is told no more than that it may not.
 */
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
  StartedLine,
} from "@ktrader/core/factory/book"
import { judgeForward } from "@ktrader/core/factory/forward"
import type { ForwardCandidate } from "@ktrader/core/factory/forward"
import { ProgramError, runProgram } from "@ktrader/core/factory/program"
import type { ProgramRun } from "@ktrader/core/factory/program"
import { couldSee, isFamily, momentsOf } from "@ktrader/core/factory/reading"
import {
  ACCEPTED_FALSE,
  PROGRAM_BATCH,
  PROGRAM_JUDGE_FORM,
} from "@ktrader/core/factory/settings"
import { BOT_REACTION } from "@ktrader/core/rule"

import { RESULT_WAIT_MS } from "../bars"
import {
  DAY,
  checkMachine,
  daysFor,
  hasEnded,
  startOf,
  unrecorded,
} from "./judge-days"
import type { Days, JudgeSetup } from "./judge-days"
import { sealNumbers } from "./numbers-seal"
import { startProcess } from "./process"

const BOOK: BookSettings = { form: PROGRAM_JUDGE_FORM, ...PROGRAM_BATCH }
/** What all candidates of a batch share, because the batch has one set of days. */
const ALIKE = ["trades", "reads", "variables", "numbers", "warmDays"] as const

/** What nothing goes without that opens days: a replay of days that everybody knows needs no lock. */
function refuseUnsafe(
  { numbersKey, wrap = [] }: JudgeSetup,
  isLocked: boolean
): void {
  if (isLocked && numbersKey === null)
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

const runOn = (
  setup: JudgeSetup,
  frozen: FreezeLine,
  found: Days,
  days: number
): ProgramRun =>
  runProgram(startProcess(startOf(setup, frozen, days)), {
    ...found,
    delayMs: BOT_REACTION.delayMs,
    resultWaitMs: RESULT_WAIT_MS,
    orders: frozen.orders,
  })

/** What a program does on open days. Its author may see all of it. */
export async function practice(
  setup: JudgeSetup,
  frozen: FreezeLine,
  days: readonly number[]
): Promise<ProgramRun> {
  const from = Math.min(...days)
  const found = await daysFor(setup, frozen, days)
  const opened = new Map(found.trades.map((one) => [one.ticker, one.openTs]))
  const run = runOn(setup, frozen, found, days.length)
  return {
    ...run,
    trades: run.trades.filter(
      ({ ticker }) => (opened.get(ticker) ?? 0) >= from
    ),
  }
}

/** What it buys on these days. Of a program that breaks: what it had bought until then. */
async function movesOn(
  setup: JudgeSetup,
  frozen: FreezeLine,
  days: readonly number[]
): Promise<Set<string>> {
  try {
    return momentsOf((await practice(setup, frozen, days)).trades)
  } catch (error) {
    if (error instanceof ProgramError) return momentsOf(error.trades)
    throw error
  }
}

interface Seen {
  frozen: FreezeLine
  days: readonly number[]
}

/** Whether what it bought in this reading makes it family of somebody who read one of these days. */
async function isOfFamily(
  setup: JudgeSetup,
  one: FreezeLine,
  moments: ReadonlySet<string>,
  days: readonly number[],
  others: readonly Seen[]
): Promise<boolean> {
  for (const { frozen: other, days: theirs } of others) {
    if (other.id === one.id) continue
    if (!other.trades.some((series) => one.trades.includes(series))) continue
    const shared = days.filter((day) => theirs.includes(day))
    if (shared.length === 0) continue
    const own = {
      key: one.key,
      moments:
        shared.length === days.length
          ? moments
          : await movesOn(setup, one, shared),
    }
    const its = { key: other.key, moments: await movesOn(setup, other, shared) }
    if (isFamily(own, its)) return true
  }
  return false
}

/** Everybody who read one of these days, with all days that each has read. */
function seenOn(lines: readonly JudgeLine[], days: readonly number[]): Seen[] {
  const ids = new Set(readersOn(lines, days, BOOK).map(({ id }) => id))
  const started = lines.flatMap((line) =>
    line.kind === "started" ? [line] : []
  )
  return [...ids].map((id) => ({
    frozen: frozenOf(lines, id),
    days: started.flatMap((line) => (line.ids.includes(id) ? line.days : [])),
  }))
}

const isSame = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
  a.size === b.size && [...a].every((one) => b.has(one))

const startedAt = (lines: readonly JudgeLine[], of: number): StartedLine => {
  const line = lines.find((one) => one.kind === "started" && one.at === of)
  if (line?.kind !== "started")
    throw new Error("The ledger does not say that this reading has started.")
  return line
}

/** One batch of first readings: the one that the ledger says has started. What is thrown is no answer, and it still counts as tries. */
export async function readFirst(
  setup: JudgeSetup,
  of: number
): Promise<(ReadingLine | RefusedLine)[]> {
  const started = startedAt(setup.lines, of)
  if (setup.lines.some((line) => line.kind === "reading" && line.of === of))
    throw new Error("This reading has its words already.")
  refuseUnsafe(setup, !started.isReplay)
  return readStarted(setup, started)
}

/** The same for the witness, who keeps no numbers. */
export async function readStarted(
  whole: JudgeSetup,
  started: StartedLine
): Promise<(ReadingLine | RefusedLine)[]> {
  // What others began later is their concern: they count this one.
  const lines = whole.lines.slice(0, whole.lines.indexOf(started))
  const setup = { ...whole, lines }
  const { now, judge, numbersKey, share, heldFrom, admits } = setup
  const { at: of, days, seed, isReplay } = started
  if (!days.every((day) => hasEnded(day, now, RESULT_WAIT_MS)))
    throw new Error("A day is a whole UTC day that has ended.")
  if (isReplay && !days.every((day) => day + DAY <= heldFrom))
    throw new Error("One of these days is held back, so this is no replay.")
  const head = { at: now, form: PROGRAM_JUDGE_FORM, judge, of }
  const refused: RefusedLine[] = []
  const taken: FreezeLine[] = []
  const refuse = (id: string, why: string, hasRead: boolean): void =>
    void refused.push({ ...head, kind: "refused", id, why, hasRead })
  for (const id of new Set(started.ids)) {
    const problem = readingProblem(lines, id, days, BOOK)
    if (problem !== null) {
      refuse(id, problem, false)
      continue
    }
    const one = frozenOf(lines, id)
    const missing = unrecorded(setup, one)
    const [first = one] = taken
    const other = ALIKE.find(
      (part) => JSON.stringify(one[part]) !== JSON.stringify(first[part])
    )
    if (missing !== null)
      refuse(
        id,
        `Broken before it began: nobody has recorded the variable ${missing}.`,
        false
      )
    else if (other !== undefined)
      refuse(id, `Its ${other} is not that of its batch. Read it alone.`, false)
    else if (taken.some(({ key }) => key === one.key))
      refuse(id, "One of its family is in this batch.", false)
    else taken.push(one)
  }
  const [first] = taken
  if (!first) return refused
  checkMachine(setup, first)
  const found = await daysFor(setup, first, days)
  const read = readBatch({
    ...found,
    candidates: taken.map((one) => ({
      id: one.id,
      orders: one.orders,
      start: () => startProcess(startOf(setup, one, days.length)),
    })),
    reaction: BOT_REACTION,
    resultWaitMs: RESULT_WAIT_MS,
    from: Math.min(...days),
    days: days.length,
    earlier: triesOn(lines, days),
    ...PROGRAM_BATCH,
    share,
    seed,
    at: now,
  })
  const others = seenOn(lines, days)
  const results: ReadingLine["results"][number][] = []
  for (const one of taken) {
    const { id, pace } = one
    const moments = read.moments.get(id) ?? new Set()
    if (await isOfFamily(setup, one, moments, days, others)) {
      refuse(id, "It may not read these days.", true)
      continue
    }
    others.push({ frozen: one, days })
    // Who acts by chance or by the clock would escape the question of its family.
    const isSteady = isSame(moments, await movesOn(setup, one, days))
    const word = read.words.get(id) ?? "broken"
    results.push({
      id,
      word: isSteady ? word : "broken",
      sees: couldSee((pace.trades / pace.days) * days.length),
    })
  }
  const line: ReadingLine = {
    ...head,
    kind: "reading",
    tries: read.tries,
    results,
    check: read.check,
    admits: admits && !isReplay,
    numbers:
      numbersKey === null
        ? read.numbers
        : sealNumbers(read.numbers, numbersKey),
  }
  return [...refused, line]
}

/**
 * The forward judge on all days since the admissions, up to and with `day`. Null when nobody is admitted.
 * What goes wrong with one candidate is said of that one alone.
 */
export async function readForward(
  setup: JudgeSetup,
  day: number
): Promise<ForwardLine | null> {
  refuseUnsafe(setup, true)
  return forwardTo(setup, day)
}

/** The same for the witness, who keeps no numbers. */
export async function forwardTo(
  setup: JudgeSetup,
  day: number
): Promise<ForwardLine | null> {
  const { lines, now, judge, numbersKey } = setup
  if (!hasEnded(day, now, RESULT_WAIT_MS))
    throw new Error("A day is a whole UTC day that has ended.")
  const stopped: string[] = []
  const missing: { id: string; why: string }[] = []
  const candidates: ForwardCandidate[] = []
  let isChecked = false
  for (const one of bookOf(lines, BOOK).candidates.values()) {
    const { frozen, place, admittedAt, isForward } = one
    if (place === null || admittedAt === null || !isForward) continue
    const first = Math.floor(admittedAt / DAY) * DAY
    if (first > day) continue
    if (!isChecked) checkMachine(setup, frozen)
    isChecked = true
    const days = Array.from(
      { length: (day - first) / DAY + 1 },
      (_, n) => first + n * DAY
    )
    let found: Days
    try {
      found = await daysFor(setup, frozen, days)
    } catch (error) {
      const why = error instanceof Error ? error.message : "unknown"
      missing.push({ id: frozen.id, why })
      continue
    }
    try {
      const { trades } = runOn(setup, frozen, found, days.length)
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
  if (candidates.length + stopped.length + missing.length === 0) return null
  const judged = judgeForward(candidates, ACCEPTED_FALSE, day + DAY)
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
    missing,
    numbers: numbersKey === null ? judged : sealNumbers(judged, numbersKey),
  }
}
