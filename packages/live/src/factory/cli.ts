/**
 * The judge of programs at a terminal. The runner of the private repository calls it. It reaches no store but
 * the folder in the job and writes no ledger by itself.
 *
 *   pnpm --silent --filter @ktrader/live judge practice job.json   what the programs do on open days, in full
 *   pnpm --silent --filter @ktrader/live judge read job.json       the batch of first readings that started at `of`
 *   pnpm --silent --filter @ktrader/live judge forward job.json    the forward judge up to the last of `days`
 *   pnpm --silent --filter @ktrader/live judge witness job.json    does the line of the moment `of` again (`witness.ts`)
 *   pnpm --silent --filter @ktrader/live judge save job.json       puts markets from files into the store (`save-days.ts`)
 *   pnpm --silent --filter @ktrader/live judge list < ledger.jsonl who stands where, and who has to be read next
 *
 * `read`, `forward` and `witness` write their lines to `out` and say nothing of them: a word counts once the ledger has it.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"

import { bookOf } from "@ktrader/core/factory/book"
import type { FreezeLine, JudgeLine } from "@ktrader/core/factory/book"
import {
  readingsDue,
  readingsUnderWay,
} from "@ktrader/core/factory/readings-due"
import type { Seal } from "@ktrader/core/factory/sealed"
import { FIRST_READING_ADMITS } from "@ktrader/core/factory/settings"
import { summarize } from "@ktrader/core/sim/stats"
import { folderStore } from "@ktrader/db"

import { backtestHistory } from "../jobs/backtest-history"
import { BOOK } from "./family"
import { practice, readFirst, readForward } from "./judge"
import { valuesIn } from "./judge-days"
import type { JudgeSetup, Start } from "./judge-days"
import { saveDays } from "./save-days"
import { witness } from "./witness"

/** Paths are seen from the folder of the job. */
interface Job {
  /** The folder of a document store that holds the datasets. */
  store: string
  datasets: Record<string, string>
  /** `ledger.jsonl`. Lines of other kinds are passed over. */
  ledger: string
  programs: Record<string, Start>
  /** For `save`. */
  files?: {
    id: string
    markets: string
    minutes?: string
    spot?: string
    source: string
  }[]
  /** For `practice` and `forward`: UTC days as "2026-01-31". */
  days: string[]
  /** For `practice`: candidates that are not frozen yet. */
  drafts?: FreezeLine[]
  /** `Seal`, with moments as dates. */
  seals: {
    series: string[]
    from: string
    countsFrom: string | null
    test: string
  }[]
  hasRun: string[]
  values?: string
  wrap?: string[]
  secondsPerDay: number
  numbersKey: string | null
  heldFrom: string
  share: number
  /** For `read` and `witness`. */
  of?: number
  judge: string
  out: string
}

const KINDS = new Set([
  "freeze",
  "started",
  "reading",
  "refused",
  "forward",
  "witness",
])

const linesOf = (text: string): JudgeLine[] =>
  text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as JudgeLine)
    .filter(({ kind }) => KINDS.has(kind))

function moment(text: string): number {
  const ts = Date.parse(text)
  if (Number.isNaN(ts)) throw new Error(`This is no date: ${text}`)
  return ts
}

const say = (text: string): void => void process.stdout.write(`${text}\n`)

async function work(mode: string, path: string): Promise<void> {
  const job = JSON.parse(readFileSync(path, "utf8")) as Job
  const at = (file: string): string => resolve(dirname(path), file)
  const store = folderStore(at(job.store))
  if (job.seals.length === 0)
    throw new Error(
      "There is no list of sealed series, and that never means that nothing is sealed."
    )
  const seals = job.seals.map((seal): Seal => ({
    ...seal,
    from: moment(seal.from),
    countsFrom: seal.countsFrom === null ? null : moment(seal.countsFrom),
  }))
  if (mode === "save") {
    for (const { markets, minutes, spot, ...about } of job.files ?? []) {
      const saved = await saveDays(store, {
        ...about,
        markets: at(markets),
        ...(minutes !== undefined && { minutes: at(minutes) }),
        ...(spot !== undefined && { spot: at(spot) }),
        seals,
        hasRun: job.hasRun,
      })
      say(`${about.id}: ${saved.toString()} markets`)
    }
    return
  }
  const setup: JudgeSetup = {
    history: backtestHistory(store, "agent"),
    datasets: job.datasets,
    lines: existsSync(at(job.ledger))
      ? linesOf(readFileSync(at(job.ledger), "utf8"))
      : [],
    seals,
    hasRun: job.hasRun,
    programs: Object.fromEntries(
      Object.entries(job.programs).map(([id, { command, cwd }]) => [
        id,
        { command, ...(cwd !== undefined && { cwd: at(cwd) }) },
      ])
    ),
    values:
      job.values === undefined
        ? undefined
        : valuesIn(readFileSync(at(job.values), "utf8"), {
            seals,
            hasRun: job.hasRun,
          }),
    wrap: job.wrap,
    secondsPerDay: job.secondsPerDay,
    numbersKey:
      job.numbersKey === null ? null : readFileSync(at(job.numbersKey), "utf8"),
    heldFrom: moment(job.heldFrom),
    admits: FIRST_READING_ADMITS,
    share: job.share,
    now: Date.now(),
    judge: job.judge,
  }
  const days = job.days.map((day) => moment(`${day}T00:00:00Z`))
  if (mode === "practice") {
    const done = []
    for (const draft of job.drafts ?? []) {
      const { trades, unfilled, missed } = await practice(setup, draft, days)
      done.push({ id: draft.id, unfilled, missed, stats: summarize(trades) })
    }
    writeFileSync(at(job.out), JSON.stringify(done))
    return
  }
  if (mode === "witness") {
    const said = await witness(setup, job.of ?? NaN)
    writeFileSync(at(job.out), `${JSON.stringify(said)}\n`)
    return
  }
  const lines: JudgeLine[] =
    mode === "read"
      ? await readFirst(setup, job.of ?? NaN)
      : [await readForward(setup, Math.max(...days))].flatMap(
          (one) => one ?? []
        )
  writeFileSync(
    at(job.out),
    lines.map((line) => `${JSON.stringify(line)}\n`).join("")
  )
  say(`${lines.length.toString()} lines for the ledger`)
}

function list(): void {
  const lines = linesOf(readFileSync(0, "utf8"))
  const { candidates, firstReading } = bookOf(lines, BOOK)
  say(`The first reading is ${firstReading}.`)
  for (const [
    id,
    { frozen, state, doubt, isDisputed, place, isForward, admittedTo },
  ] of candidates)
    say(
      [
        id,
        `${state}${state === "in doubt" && doubt ? ` (${doubt.why})` : ""}${isDisputed ? ", disputed" : ""}`,
        ...(frozen.openUntil === null ? ["open door"] : []),
        ...(isForward ? [`forward at place ${place?.toString() ?? ""}`] : []),
        ...(admittedTo ? [`admitted to ${admittedTo}`] : []),
        `${frozen.program} at ${frozen.commit.slice(0, 7)}`,
      ].join(" | ")
    )
  const day = (ts: number): string => new Date(ts).toISOString().slice(0, 10)
  for (const { at, ids } of readingsUnderWay(lines, BOOK))
    say(
      `has begun and has no answer: ${ids.join(" ")} | do the same start again: ${new Date(at).toISOString()}`
    )
  for (const { id, why, waitsFor, readDays } of readingsDue(lines, BOOK))
    say(
      [
        `read next: ${id}`,
        why,
        ...(waitsFor ? [`waits for ${waitsFor}`] : []),
        ...(readDays.length > 0
          ? [`not on ${readDays.map(day).join(" ")}`]
          : []),
      ].join(" | ")
    )
}

const [mode = "", path] = process.argv.slice(2)
async function main(): Promise<void> {
  if (mode === "list") list()
  else if (
    ["save", "practice", "read", "forward", "witness"].includes(mode) &&
    path
  )
    await work(mode, path)
  else
    throw new Error(
      "Say save, practice, read, forward or witness with a job, or list."
    )
}
main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`
  )
  process.exitCode = 1
})
