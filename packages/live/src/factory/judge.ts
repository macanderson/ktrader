/**
 * The judge at work: takes the line that says what is read (`StartedLine`), reads the days through the one
 * reader of history (`judge-days.ts`), and gives back the lines for the ledger. `cli.ts` is its door, and the
 * runner of the private repository the only one who calls it for a real reading.
 *
 * The order is the point. The ledger says that days are opened before one is, so no end of this job is an
 * answer that nobody counts. The ledger and the seals are asked before a day is opened, and the numbers can be
 * locked before there are any. Whoever reads what one of its family has read is told no more than that it may not.
 */
import type { BacktestStats, BacktestTrade } from "@ktrader/core/backtest"
import { agreementOf } from "@ktrader/core/factory/agreement"
import { ThinDays, readBatch } from "@ktrader/core/factory/batch"
import { bookOf, readingProblem, triesOn } from "@ktrader/core/factory/book"
import type {
  ForwardLine,
  FreezeLine,
  JudgeLine,
  ReadingLine,
  RefusedLine,
  StartedLine,
} from "@ktrader/core/factory/book"
import { judgeForward } from "@ktrader/core/factory/forward"
import type { ForwardCandidate } from "@ktrader/core/factory/forward"
import type { BatchReading } from "@ktrader/core/factory/batch"
import { ProgramError } from "@ktrader/core/factory/program"
import type { ProgramRun } from "@ktrader/core/factory/program"
import { couldSee, wordOf } from "@ktrader/core/factory/reading"
import {
  ACCEPTED_FALSE,
  AGREEMENT,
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
  sealedFor,
  unrecorded,
} from "./judge-days"
import type { Days, JudgeSetup } from "./judge-days"
import {
  BOOK,
  during,
  frozenOf,
  isOfFamily,
  movesOn,
  runOn,
  seenOn,
} from "./family"
import { sealNumbers } from "./numbers-seal"
import { startProcess } from "./process"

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

/** What a program does on open days. Its author may see all of it, so no held-back day is opened. */
export async function practice(
  setup: JudgeSetup,
  frozen: FreezeLine,
  days: readonly number[]
): Promise<ProgramRun> {
  if (!days.every((day) => day + DAY <= setup.heldFrom))
    throw new Error("One of these days is held back.")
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
  if (started.form !== PROGRAM_JUDGE_FORM)
    throw new Error("This reading was started for another judge.")
  if (!days.every((day) => hasEnded(day, now, RESULT_WAIT_MS)))
    throw new Error("A day is a whole UTC day that has ended.")
  const head = { at: now, form: PROGRAM_JUDGE_FORM, judge, of }
  const refused: RefusedLine[] = []
  const taken: FreezeLine[] = []
  const refuse = (id: string, why: string, hasRead: boolean): void =>
    void refused.push({ ...head, kind: "refused", id, why, hasRead })
  if (isReplay && !days.every((day) => day + DAY <= heldFrom)) {
    for (const id of started.ids)
      refuse(id, "One of these days is held back, so this is no replay.", false)
    return refused
  }
  for (const id of new Set(started.ids)) {
    const problem = readingProblem(lines, id, days, BOOK)
    if (problem !== null) {
      refuse(id, problem, false)
      continue
    }
    const one = frozenOf(lines, id)
    const missing = unrecorded(setup, one)
    const shut = sealedFor(setup, one, days)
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
    else if (shut !== null) refuse(id, shut, false)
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
  if (Math.max(...days) + DAY + lagOf(found) + RESULT_WAIT_MS > now) {
    const why =
      "Its contracts live longer than a day, and one that opened on the last of these days may still be open. Read days that ended earlier."
    for (const { id } of taken) refuse(id, why, false)
    return refused
  }
  const input: Parameters<typeof readBatch>[0] = {
    ...found,
    candidates: taken.map((one) => ({
      id: one.id,
      orders: one.orders,
      most: one.mostContracts,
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
  }
  let read: BatchReading
  try {
    read = readBatch(input)
  } catch (error) {
    if (!(error instanceof ThinDays)) throw error
    for (const { id } of taken) refuse(id, error.message, false)
    return refused
  }
  // The lab told of a minute too early, so no candidate has run. The line switches the first reading off.
  if (read.check.canary === "alarm")
    for (const { id } of taken)
      refuse(id, "The canary found the lab early, so nobody is read.", false)
  const runs = read.check.canary === "alarm" ? [] : taken
  const others = seenOn(lines, days)
  const results: ReadingLine["results"][number][] = []
  for (const one of runs) {
    const { id, pace } = one
    const moments = read.moments.get(id) ?? new Set()
    const word = read.words.get(id) ?? "broken"
    // Who acts by chance or by the clock would escape the question of its family.
    const moves = await movesOn(setup, one, days)
    if (moves.hasEnded !== read.ended.has(id)) {
      // Once is no proof against a program: a machine fails now and then.
      if (!(await movesOn(setup, one, days)).hasEnded)
        throw new Error(
          `${id} ended on the way in one of three runs, so nothing is said. Do the same start again.`
        )
      moves.hasEnded = true
    }
    const isSteady = isSame(moments, during(moves, days))
    if (await isOfFamily(setup, one, moves, days, others)) {
      refuse(id, "It may not read these days.", true)
      continue
    }
    others.push({ frozen: one, days })
    results.push({
      id,
      word: isSteady && !moves.hasEnded ? word : "broken",
      sees: couldSee((pace.trades / pace.days) * days.length),
    })
  }
  // What broke or bought nothing may have been the machine. Then nothing is said, and the same start is done again.
  checkMachine(setup, first)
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

/**
 * How long after a day the last contract that opened on it can still be open, when contracts live longer than a day.
 * Saved days hold what has settled, so until then something is missing that nobody sees.
 */
const lagOf = ({ trades: markets }: Days): number => {
  const life = markets.reduce(
    (most, { openTs, closeTs }) => Math.max(most, closeTs - openTs),
    0
  )
  return life > DAY ? life : 0
}

const openedSince = (
  { trades: markets }: Days,
  trades: readonly BacktestTrade[],
  from: number
): BacktestTrade[] => {
  const opened = new Map(markets.map((one) => [one.ticker, one.openTs]))
  return trades.filter(({ ticker }) => (opened.get(ticker) ?? 0) >= from)
}

/**
 * What the reading that admitted it at this moment showed. Run again, because the ledger holds the numbers locked.
 * Throws when it is not what was read: then nothing can be compared.
 */
async function firstReadingOf(
  setup: JudgeSetup,
  frozen: FreezeLine,
  admittedAt: number
): Promise<BacktestStats> {
  const { lines } = setup
  const reading = lines.find(
    (line) => line.kind === "reading" && line.at === admittedAt
  )
  if (reading?.kind !== "reading")
    throw new Error("The ledger does not hold the reading that admitted it.")
  const { days } = startedAt(lines, reading.of)
  const found = await daysFor(setup, frozen, days)
  const { trades } = runOn(setup, frozen, found, days.length)
  const own = openedSince(found, trades, Math.min(...days))
  const { word, stats } = wordOf(own, reading.tries, days.length)
  if (word !== "passed")
    throw new Error("Run again, its first reading does not pass.")
  return stats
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
  const agreed: string[] = []
  const doubted: string[] = []
  const candidates: ForwardCandidate[] = []
  let isChecked = false
  for (const one of bookOf(lines, BOOK).candidates.values()) {
    const { frozen, place, admittedAt, isForward } = one
    if (place === null || admittedAt === null || !isForward) continue
    const from = Math.floor(admittedAt / DAY) * DAY
    if (from > day) continue
    if (!isChecked) checkMachine(setup, frozen)
    isChecked = true
    const days = Array.from(
      { length: (day - from) / DAY + 1 },
      (_, n) => from + n * DAY
    )
    let found: Days
    let first: BacktestStats
    try {
      found = await daysFor(setup, frozen, days)
      first = await firstReadingOf(setup, frozen, admittedAt)
    } catch (error) {
      const why = error instanceof Error ? error.message : "unknown"
      missing.push({ id: frozen.id, why })
      continue
    }
    try {
      const { trades } = runOn(setup, frozen, found, days.length)
      // Everything that could be bought until then has settled.
      const until = day + DAY - lagOf(found)
      candidates.push({
        id: frozen.id,
        key: frozen.key,
        place,
        admittedAt,
        mostContracts: frozen.mostContracts,
        line: 0,
        markets: found.trades,
        trades,
        until,
      })
      const own = openedSince(found, trades, admittedAt)
      const span = { admittedAt, until }
      const answer = agreementOf(first, own, span, AGREEMENT)
      if (answer !== null)
        (answer === "agrees" ? agreed : doubted).push(frozen.id)
    } catch (error) {
      if (!(error instanceof ProgramError)) throw error
      stopped.push(frozen.id)
    }
  }
  if (candidates.length + stopped.length + missing.length === 0) return null
  // A stop is for good, so it may not come from a machine that died on the way.
  const [broken] = stopped
  if (broken !== undefined) checkMachine(setup, frozenOf(lines, broken))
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
    agreed,
    doubted,
    missing,
    numbers: numbersKey === null ? judged : sealNumbers(judged, numbersKey),
  }
}
