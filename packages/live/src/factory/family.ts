/**
 * Who is of the family of whom, by what each bought: the judge runs earlier readers again on the days of their
 * own readings. The two rules, one key or half of the same moments, are in `isFamily`.
 */
import { bookOf, readersOn } from "@ktrader/core/factory/book"
import type {
  BookSettings,
  FreezeLine,
  JudgeLine,
} from "@ktrader/core/factory/book"
import { ProgramError, runProgram } from "@ktrader/core/factory/program"
import type { ProgramRun } from "@ktrader/core/factory/program"
import { isFamily, momentsOf } from "@ktrader/core/factory/reading"
import {
  PROGRAM_BATCH,
  PROGRAM_JUDGE_FORM,
} from "@ktrader/core/factory/settings"
import { BOT_REACTION } from "@ktrader/core/rule"

import { RESULT_WAIT_MS } from "../bars"
import { DAY, daysFor, sealedFor, startOf } from "./judge-days"
import type { Days, JudgeSetup } from "./judge-days"
import { startProcess } from "./process"

export const BOOK: BookSettings = { form: PROGRAM_JUDGE_FORM, ...PROGRAM_BATCH }

export const frozenOf = (
  lines: readonly JudgeLine[],
  id: string
): FreezeLine => {
  const one = bookOf(lines, BOOK).candidates.get(id)
  if (!one) throw new Error(`${id} was never frozen.`)
  return one.frozen
}

export const runOn = (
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

/** What a program did in one run. */
export interface Moves {
  /** What it bought, by the UTC day that the market opened on. Of one that ended on the way: until then. */
  on: ReadonlyMap<number, ReadonlySet<string>>
  hasEnded: boolean
}

export async function movesOn(
  setup: JudgeSetup,
  frozen: FreezeLine,
  days: readonly number[]
): Promise<Moves> {
  const found = await daysFor(setup, frozen, days)
  let trades: ProgramRun["trades"]
  let hasEnded = false
  try {
    trades = runOn(setup, frozen, found, days.length).trades
  } catch (error) {
    if (!(error instanceof ProgramError)) throw error
    trades = error.trades
    hasEnded = true
  }
  const of = (from: number): Set<string> => {
    const open = new Set(
      found.trades.flatMap(({ ticker, openTs }) =>
        openTs >= from && openTs < from + DAY ? [ticker] : []
      )
    )
    return momentsOf(trades.filter(({ ticker }) => open.has(ticker)))
  }
  return { on: new Map(days.map((day) => [day, of(day)])), hasEnded }
}

export const during = (
  { on }: Moves,
  days: readonly number[]
): ReadonlySet<string> =>
  new Set(days.flatMap((day) => [...(on.get(day) ?? [])]))

/** One reading that somebody had. */
export interface Seen {
  frozen: FreezeLine
  days: readonly number[]
}

/**
 * Whether what it bought in this reading makes it family of somebody who read one of these days. Each is run on
 * all the days of its own reading and only then are the shared ones compared: a program that idles or learns at
 * the start of its days does something else when it starts later.
 */
export async function isOfFamily(
  setup: JudgeSetup,
  one: FreezeLine,
  moves: Moves,
  days: readonly number[],
  others: readonly Seen[]
): Promise<boolean> {
  for (const { frozen: other, days: theirs } of others) {
    if (other.id === one.id) continue
    if (!other.trades.some((series) => one.trades.includes(series))) continue
    const shared = days.filter((day) => theirs.includes(day))
    if (shared.length === 0) continue
    // What it did after the last shared day says nothing, and those days may not be saved yet.
    const until = theirs.filter((day) => day <= Math.max(...shared))
    // It was started there and refused: a day that is shut was read by nobody.
    if (sealedFor(setup, other, until) !== null) continue
    const own = { key: one.key, moments: during(moves, shared) }
    const its = {
      key: other.key,
      moments: during(await movesOn(setup, other, until), shared),
    }
    if (isFamily(own, its)) return true
  }
  return false
}

/** Every reading of whoever read one of these days. */
export function seenOn(
  lines: readonly JudgeLine[],
  days: readonly number[]
): Seen[] {
  const ids = new Set(readersOn(lines, days, BOOK).map(({ id }) => id))
  const started = lines.flatMap((line) =>
    line.kind === "started" ? [line] : []
  )
  return [...ids].flatMap((id) =>
    started.flatMap((line) =>
      line.ids.includes(id)
        ? [{ frozen: frozenOf(lines, id), days: line.days }]
        : []
    )
  )
}
