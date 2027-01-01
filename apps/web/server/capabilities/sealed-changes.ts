/**
 * The log of changes by agents (`store.ts`) without the results from the sealed weeks. The log
 * keeps what was asked for and what came of it, results too, and it stays as it is: they are
 * withheld when an agent reads it, so entries from before this file are covered. Which command
 * shows what is in `research-log.ts`, and a new command does not compile without a line there.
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
import { type AnyLogRule, logRuleOf } from "./research-log"
import {
  canBeSealed,
  isSealedExperiment,
  isSealedReading,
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

const fieldsOf = (input: unknown): Record<string, unknown> =>
  typeof input === "object" && input !== null
    ? (input as Record<string, unknown>)
    : {}

type Source = Parameters<typeof isSealedExperiment>[0]

/** What data every experiment read, by its id. None when the registry cannot be read: everything that can be kept is then kept. */
async function readSources({
  viewer,
  tools,
}: LogContext): Promise<ReadonlyMap<string, Source>> {
  try {
    const db = await tools.openDb()
    const sources = db && (await listExperimentSources(db, viewer))
    return new Map(
      sources === null || sources === NO_EXPERIMENT_REGISTRY
        ? []
        : sources.map((one) => [one.id, one])
    )
  } catch (error) {
    logError("looking up the experiments in the log of changes", error)
    return new Map()
  }
}

/** Whether what a call was about is kept from agents. An experiment that nobody knows is. */
function isKept(
  { about }: AnyLogRule,
  input: unknown,
  sources: ReadonlyMap<string, Source>
): boolean {
  if (about === "nothing") return false
  if (about === "always") return true
  const one = about(fieldsOf(input))
  if (one === null) return false
  const source = sources.get(one.id)
  return (
    source === undefined ||
    (one.dataTo === undefined
      ? isSealedExperiment(source, "agent")
      : isSealedReading(source, { dataTo: one.dataTo }, "agent"))
  )
}

const KEPT = "Not shown to an agent"

/** What was sent, field by field. A text in its place when none of it may be shown. */
const inputShown = ({ fields }: AnyLogRule, input: unknown): unknown => {
  const sent = Object.entries(fieldsOf(input))
  // Something that is no object can hold any words.
  const isOther = typeof input !== "object" || input === null
  return isOther ||
    (sent.length > 0 && sent.every(([field]) => fields[field] !== "shown"))
    ? SEALED_TEXT
    : Object.fromEntries(
        sent.map(([field, value]) => [
          field,
          fields[field] === "shown" ? value : KEPT,
        ])
      )
}

const isLineShown = ({ lines, fields }: AnyLogRule, label: string): boolean =>
  lines === "all" || (lines?.includes(label) ?? fields[label] === "shown")

function entryShown(
  one: Approval,
  rule: AnyLogRule,
  sources: ReadonlyMap<string, Source>
): Approval {
  const kept = isKept(rule, one.input, sources)
  const outcome =
    one.outcome !== null &&
    (rule.outcome === "refusals_kept"
      ? one.state !== "done"
      : kept && rule.outcome === "kept")
      ? SEALED_TEXT
      : one.outcome
  return kept
    ? {
        ...one,
        input: fieldsOf(inputShown(rule, one.input)),
        details: one.details.map(({ label, value }) => ({
          label,
          value: isLineShown(rule, label) ? value : KEPT,
        })),
        outcome,
      }
    : { ...one, outcome }
}

const needsSources = (capabilities: readonly { capability: string }[]) =>
  capabilities.some(
    ({ capability }) => typeof logRuleOf(capability)?.about === "function"
  )

/** These calls of a wake as an agent may read them: what was sent to some commands holds results. */
export async function callsForAgent(
  calls: readonly AskedTool[],
  context: LogContext
): Promise<AskedTool[]> {
  if (!canBeSealed("agent")) return [...calls]
  const sources = needsSources(calls)
    ? await readSources(context)
    : new Map<string, Source>()
  return calls.map((one) => {
    const rule = logRuleOf(one.capability)
    return rule && isKept(rule, one.input, sources)
      ? { ...one, input: inputShown(rule, one.input) }
      : one
  })
}

/** These entries as an agent may read them, by the rules of `RESEARCH_LOG`. */
export async function changesForAgent(
  changes: readonly Approval[],
  context: LogContext
): Promise<Approval[]> {
  const looks = changes.map((one) => withoutSealedLook(one, "agent"))
  if (!canBeSealed("agent")) return looks
  const sources = needsSources(looks)
    ? await readSources(context)
    : new Map<string, Source>()
  return looks.map((one) => {
    const rule = logRuleOf(one.capability)
    return rule ? entryShown(one, rule, sources) : one
  })
}
