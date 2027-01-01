/**
 * The log of changes by agents (`store.ts`) without the results from the sealed weeks. The log
 * keeps what was asked for and what came of it, results too, and it stays as it is: they are
 * withheld when an agent reads it, so entries from before this file are covered.
 *
 * Whatever shows entries of the log to an agent takes them from `changesForAgent`, and
 * whatever shows what was sent to a capability takes that from `callsForAgent`.
 */
import type { Approval } from "@ktrader/capabilities/approval"
import { listExperimentSources, NO_EXPERIMENT_REGISTRY } from "@ktrader/db"
import { sealedAfterIn } from "@ktrader/live/jobs/backtest-history"
import { type Caller, SEALED_WORDS } from "@ktrader/live/jobs/seal"

import { logError } from "../log"
import type { AskedTool } from "../shepherd/store"
import type { Context } from "./handler"
import {
  canBeSealed,
  isSealedExperiment,
  SEALED_TEXT,
} from "./sealed-experiments"

interface LogContext {
  viewer: Context["viewer"]
  tools: Pick<Context["tools"], "openDb">
}

/** A look at the locked weeks leaves its result in the log. One that read days which are sealed for the caller is told without it. */
export const withoutSealedLook = (one: Approval, caller: Caller): Approval =>
  one.capability === "backtest_look" &&
  one.outcome !== null &&
  one.askedTs > sealedAfterIn(String(one.input.dataset), caller)
    ? { ...one, outcome: SEALED_WORDS }
    : one

/** The lines of `experiment_record_result` that say nothing of a result. Any other one is withheld. */
const SHOWN_LINES: ReadonlySet<string> = new Set([
  "Experiment",
  "Status",
  "Links",
])

const withoutResult = (one: Approval): Approval => ({
  ...one,
  details: one.details.map(({ label, value }) => ({
    label,
    value: SHOWN_LINES.has(label) ? value : "Not shown to an agent",
  })),
  outcome: one.outcome && SEALED_TEXT,
})

/** The fields of `experiment_record_result` that say nothing of a result. Any other one is withheld. */
const SHOWN_FIELDS: ReadonlySet<string> = new Set(["id", "status", "links"])

const fieldsOf = (input: unknown): Record<string, unknown> =>
  typeof input === "object" && input !== null
    ? (input as Record<string, unknown>)
    : {}

/** The experiments that are not sealed. None when the registry cannot be read: every result is then withheld. */
async function openExperiments({
  viewer,
  tools,
}: LogContext): Promise<ReadonlySet<string>> {
  try {
    const db = await tools.openDb()
    const sources = db && (await listExperimentSources(db, viewer))
    return new Set(
      sources === null || sources === NO_EXPERIMENT_REGISTRY
        ? []
        : sources
            .filter((one) => !isSealedExperiment(one, "agent"))
            .map(({ id }) => id)
    )
  } catch (error) {
    logError("looking up the experiments in the log of changes", error)
    return new Set()
  }
}

/** These calls of a wake as an agent may read them: the input of two of them holds results. */
export async function callsForAgent(
  calls: readonly AskedTool[],
  context: LogContext
): Promise<AskedTool[]> {
  if (!canBeSealed("agent")) return [...calls]
  const open = calls.some(
    ({ capability }) => capability === "experiment_record_result"
  )
    ? await openExperiments(context)
    : new Set<string>()
  return calls.map((one) => {
    // Results of the old record, some of them from the sealed weeks.
    if (one.capability === "experiment_import")
      return { ...one, input: SEALED_TEXT }
    if (one.capability !== "experiment_record_result") return one
    const sent = fieldsOf(one.input)
    return open.has(String(sent.id))
      ? one
      : {
          ...one,
          input: Object.fromEntries(
            Object.entries(sent).map(([field, value]) => [
              field,
              SHOWN_FIELDS.has(field) ? value : "Not shown to an agent",
            ])
          ),
        }
  })
}

/**
 * These entries as an agent may read them. `experiment_register` shows nothing of a result
 * but in a refusal, which named the verdicts of other experiments once, and
 * `experiment_import` only counts and names files.
 */
export async function changesForAgent(
  changes: readonly Approval[],
  context: LogContext
): Promise<Approval[]> {
  const looks = changes.map((one) => withoutSealedLook(one, "agent"))
  if (!canBeSealed("agent")) return looks
  const open = looks.some(
    ({ capability }) => capability === "experiment_record_result"
  )
    ? await openExperiments(context)
    : new Set<string>()
  return looks.map((one) => {
    if (one.capability === "experiment_record_result")
      return open.has(String(one.input.id)) ? one : withoutResult(one)
    return one.capability === "experiment_register" && one.state !== "done"
      ? { ...one, outcome: one.outcome && SEALED_TEXT }
      : one
  })
}
