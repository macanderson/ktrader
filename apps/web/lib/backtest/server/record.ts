/**
 * The record of runs: one document per person and dataset, in file storage.
 *
 * A run is written down when it starts, before any of its data is handed out,
 * so a run counts whether or not its page ever comes back with a result. That is
 * why this is not the `trials` table: a trial is a result, and there is none yet.
 *
 * Every change is a compare-and-swap. Of two tabs that ask for the same look at
 * the locked weeks in the same moment, one is written down and the other finds it
 * there. Nothing is ever removed from the record.
 */
import { setTimeout as sleep } from "node:timers/promises"

import type {
  BacktestStats,
  BacktestVerdict,
  Reaction,
  Rule,
} from "@ktrader/core"
import type { KScores } from "@ktrader/core/account"
import { tradeHash } from "@ktrader/core/rules/trade-hash"
import type { DocumentStore, JsonDocument, Viewer } from "@ktrader/db"
import { jsonDocument } from "@ktrader/db"
import {
  type Check,
  isAmount,
  isBoolean,
  isCount,
  isId,
  isMoment,
  isNumber,
  isText,
  listOf,
  oneOf,
  orMissing,
  orNull,
  shape,
} from "@ktrader/db/check"
import { isRule, withRuleOfToday, withStoredRule } from "@ktrader/db/documents"

import type { MissingEvents, RunEnd, RunMoney, RunView } from "../api"

export interface RunRecord {
  /** Oldest first. */
  runs: RunView[]
}

export const isStats = shape<BacktestStats>({
  trades: isCount,
  markets: isCount,
  days: isCount,
  net: isNumber,
  margin: isAmount,
  t: isNumber,
  winRate: isAmount,
  avgPaid: isAmount,
  pnl: isNumber,
  fees: isNumber,
  maxDrawdown: isAmount,
  worstDay: isNumber,
  bestDay: isNumber,
})

export const isVerdict = oneOf<BacktestVerdict>({
  loses: true,
  too_few: true,
  could_be_luck: true,
  promising: true,
})

/** Longer than any order a person or a bot would wait with. */
const LONGEST_DELAY_MS = 600_000

export const isReaction: Check<Reaction> = (value): value is Reaction =>
  shape<Reaction>({
    kind: oneOf<Reaction["kind"]>({ bot: true, hand: true }),
    delayMs: isAmount,
  })(value) && value.delayMs <= LONGEST_DELAY_MS

const isKScores = shape<KScores>({
  profit: isAmount,
  safety: isAmount,
  days: isAmount,
  paths: isAmount,
  start: isAmount,
  low: isAmount,
  middle: isAmount,
  high: isAmount,
  profitable: isAmount,
  dead: isAmount,
  fall: isAmount,
})

export const isRunMoney = shape<RunMoney>({
  start: isAmount,
  end: isAmount,
  days: isAmount,
  kScores: orMissing(orNull(isKScores)),
})

const isResult = shape<Extract<RunEnd, { kind: "result" }>>({
  kind: oneOf({ result: true }),
  ts: isMoment,
  stats: isStats,
  verdict: isVerdict,
  account: orMissing(isRunMoney),
})
const isProblem = shape<Extract<RunEnd, { kind: "problem" }>>({
  kind: oneOf({ problem: true }),
  ts: isMoment,
  problem: isText,
})
const isEnd: Check<RunEnd> = (value): value is RunEnd =>
  isResult(value) || isProblem(value)

const isMissing = shape<MissingEvents>({
  events: isCount,
  days: listOf(
    shape<MissingEvents["days"][number]>({
      day: isId,
      events: isCount,
      isEmpty: isBoolean,
    })
  ),
  uncountedDays: isCount,
})

const isRecord = shape<RunRecord>({
  runs: listOf(
    shape<RunView>({
      id: isId,
      ts: isMoment,
      datasetVersion: isId,
      ruleHash: isId,
      rule: isRule,
      reaction: isReaction,
      locked: isBoolean,
      from: isMoment,
      to: isMoment,
      missing: orMissing(isMissing),
      end: orNull(isEnd),
    })
  ),
})

/** The record as it is in storage, with every rule in the shape of today. */
const inShapeOfToday = (saved: unknown): unknown =>
  typeof saved === "object" &&
  saved !== null &&
  "runs" in saved &&
  Array.isArray(saved.runs)
    ? { ...saved, runs: saved.runs.map(withRuleOfToday) }
    : saved

/** The document's name. A dataset's id is a plain word, and so is a person's. */
export const recordName = ({ userId }: Viewer, datasetId: string): string =>
  `backtest/${userId}/${datasetId}.json`

const documentOf = (
  viewer: Viewer,
  datasetId: string
): JsonDocument<RunRecord> =>
  jsonDocument(
    recordName(viewer, datasetId),
    (saved) => {
      const record = inShapeOfToday(saved)
      return isRecord(record) ? record : null
    },
    // Runs from before are written back as they were: nothing in the record changes.
    (record) => ({ ...record, runs: record.runs.map(withStoredRule) })
  )

/** Runs that count as tries: all but those that are known to have ended before they showed a result. */
export const tries = (runs: readonly RunView[]): RunView[] =>
  runs.filter(({ end }) => end?.kind !== "problem")

/** `damaged` when there is a document and it cannot be read. An empty record when there is none. */
export async function readRecord(
  store: DocumentStore,
  viewer: Viewer,
  datasetId: string
): Promise<RunRecord | "damaged"> {
  const { value, etag } = await documentOf(viewer, datasetId).load(store)
  if (value) return value
  return etag === null ? { runs: [] } : "damaged"
}

const ATTEMPTS = 20

/**
 * Loads, changes and saves until nobody else came in between. `change` can run
 * more than once, also on its own result when an answer got lost on the way, so
 * it has to be safe to repeat. It returns the record it was given to leave it as
 * it is, or a word to refuse: then nothing is written either.
 *
 * Unlike `updateDocument`, this never takes a damaged record for an empty one:
 * that would start the count of tries from zero.
 */
async function change<Refused extends string>(
  store: DocumentStore,
  viewer: Viewer,
  datasetId: string,
  next: (record: RunRecord) => RunRecord | Refused
): Promise<RunRecord | Refused | "damaged"> {
  const document = documentOf(viewer, datasetId)
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const { value, etag } = await document.load(store)
    if (value === null && etag !== null) return "damaged"
    const record = value ?? { runs: [] }
    const changed = next(record)
    if (typeof changed === "string" || changed === record) return changed
    if ((await document.replace(store, changed, etag)) !== null) return changed
    await sleep(Math.random() * 20 * attempt)
  }
  throw new Error("The record of runs kept changing while a run was added.")
}

export type Started =
  /** Written down. `tried` counts the runs so far, this one included. */
  | { tried: number }
  | "damaged"
  /** This rule has had its look at the locked weeks. */
  | "already_looked"
  /** A look at the locked weeks is for a rule that has shown a result on the open ones. */
  | "not_tried"

/**
 * Writes a run down before it gets any data. A locked run is refused when its
 * rule has had its look. Rules with the same `nameOf` are one rule. The name is
 * worked out from each stored rule and not read from its `ruleHash`, so a look
 * stays spent however rules were hashed when it was taken.
 */
export async function recordStart(
  store: DocumentStore,
  viewer: Viewer,
  datasetId: string,
  run: RunView,
  nameOf: (rule: Rule) => string = (rule) => tradeHash(rule)
): Promise<Started> {
  const changed = await change(store, viewer, datasetId, (record) => {
    const { runs } = record
    // After a lost answer this very run can be there already.
    if (runs.some(({ id }) => id === run.id)) return record
    if (run.locked) {
      const name = nameOf(run.rule)
      const same = runs.filter(({ rule }) => nameOf(rule) === name)
      if (same.some(({ locked }) => locked)) return "already_looked"
      if (!same.some(({ locked, end }) => !locked && end?.kind === "result"))
        return "not_tried"
    }
    return { runs: [...runs, run] }
  })
  if (typeof changed === "string") return changed
  const at = changed.runs.findIndex(({ id }) => id === run.id)
  return { tried: tries(changed.runs.slice(0, at)).length + 1 }
}

/** Writes down how a run ended. The first word stands: a second report changes nothing. */
export async function recordEnd(
  store: DocumentStore,
  viewer: Viewer,
  datasetId: string,
  runId: string,
  end: RunEnd
): Promise<{ run: RunView; runs: RunView[] } | "damaged" | "no_run"> {
  const changed = await change(store, viewer, datasetId, (record) => {
    const { runs } = record
    const run = runs.find(({ id }) => id === runId)
    if (!run) return "no_run"
    if (run.end !== null) return record
    return { runs: runs.map((one) => (one === run ? { ...run, end } : one)) }
  })
  if (typeof changed === "string") return changed
  const run = changed.runs.find(({ id }) => id === runId)
  return run ? { run, runs: changed.runs } : "no_run"
}
