/**
 * The one way in for the agent, MCP, the CLI and any other program: checks the name, the
 * account and the input, and answers. A change is written down first and then made, at
 * once: nothing waits for a yes.
 */
import { type ApprovalCard, ask, cardOf } from "@ktrader/capabilities/approval"
import type { Chart } from "@ktrader/capabilities/chart"
import { chartSummary } from "@ktrader/capabilities/chart-summary"
import { botOf, inputProblems } from "@ktrader/capabilities/capability"
import {
  CAPABILITIES,
  isCapabilityName,
  isChange,
} from "@ktrader/capabilities/registry"
import { whyOf } from "@ktrader/capabilities/why"

import { accountOf, type Answer } from "../http"
import { logCall, logError, logRefusal } from "../log"

import { mayUse } from "./access"
import { carry, UNKNOWN } from "./carry"
import {
  type Change,
  type ChangeContext,
  no,
  type Reader,
  yes,
} from "./handler"
import { experimentProblem } from "./experiments-read"
import { CHANGES, READERS } from "./handlers"
import { agentProblem } from "./may-call"
import { changeApprovals, fileOld } from "./store"

export interface Asker extends ChangeContext {
  /** The conversation in the app, or the wake of the shepherd. Null for the other ways. */
  conversation: string | null
}

const TOO_LATE = no(
  409,
  "too_late",
  "Nobody waited for this any more, so nothing was changed."
)

export interface Outcome {
  kind: "done"
  value: unknown
  /** The entry of a change. */
  approval?: ApprovalCard
}

/** Does it, and leaves a line in the server's log about it: also about a read and a refusal. */
export async function invoke(
  name: string,
  sent: unknown,
  asker: Asker
): Promise<Answer<Outcome>> {
  let outcome = "failed"
  try {
    const answer = await answerTo(name, sent, asker)
    outcome = answer.ok ? "done" : answer.refusal.reason
    return answer
  } finally {
    logCall({
      capability: isCapabilityName(name) ? name : null,
      via: asker.via,
      account: accountOf(asker.viewer),
      outcome,
    })
  }
}

async function answerTo(
  name: string,
  sent: unknown,
  asker: Asker
): Promise<Answer<Outcome>> {
  if (!isCapabilityName(name))
    return no(404, "no_capability", `There is no capability called ${name}.`)
  const { needs, input } = CAPABILITIES[name]
  if (!mayUse(asker.viewer, needs)) {
    // These ways in ask a route for `signed_in` only, so the line of a refused change is written here.
    if (isChange(name)) logRefusal("not_allowed", accountOf(asker.viewer))
    return no(
      403,
      "not_allowed",
      "This account does not include this part of ktrader."
    )
  }
  const read = input.safeParse(sent ?? {})
  if (!read.success) return no(400, "bad_input", inputProblems(read.error))

  const acted = botOf(CAPABILITIES[name])
  const asked = acted === "named" ? (read.data as { bot: string }).bot : acted
  const bot =
    asked === null || asked === "several"
      ? null
      : await asker.tools.listedBot(asked)
  if (bot?.ok === false) return bot
  const refused = agentProblem(name, bot?.value.viewer ?? null, asker)
  if (refused) return refused

  // The type of each input belongs to its handler, and the lookup by name loses that.
  if (!isChange(name)) {
    const reader = READERS[name] as Reader<typeof name>
    const answer = await reader(read.data as never, asker)
    return answer.ok ? yes({ kind: "done", value: answer.value }) : answer
  }
  const unknown = await experimentProblem(whyOf(read.data)?.experiment, asker)
  if (unknown) return unknown
  const change = CHANGES[name] as Change<typeof name>
  const plan = await change.prepare(read.data as never, asker)
  if (!plan.ok) return plan
  if (asker.tools.store.kind === "memory")
    return no(
      503,
      "no_file_storage",
      "There is no file storage, so no change can be written down. Set DOCUMENTS_BUCKET on the server and restart it."
    )
  if (asker.over?.aborted) return TOO_LATE
  const askedTs = asker.tools.now()
  const id = asker.tools.newId()
  await changeApprovals(asker.tools.store, asker.viewer, (approvals) =>
    ask(approvals, {
      id,
      capability: name,
      input: read.data as Record<string, unknown>,
      ...plan.value,
      via: asker.via,
      conversation: asker.conversation,
      askedTs,
    })
  )
  // The entry stays, as one that nobody carried out.
  if (asker.over?.aborted) return TOO_LATE
  const work = carry(id, asker)
  // Once it has begun it comes to its end, also when nobody waits for the answer any more.
  asker.tools.waitUntil(work)
  const one = await work
  // The change is made, so nothing here may turn it into a failure. The next one files as well.
  await fileOld(asker.tools.store, asker.viewer, asker.tools.now()).catch(
    (error: unknown) => {
      logError("filing the older changes by agents", error)
    }
  )
  const { state, outcome, summary, details } = one ?? {}
  if (!one || state !== "done")
    return no(
      409,
      outcome === UNKNOWN ? "outcome_unknown" : "not_done",
      outcome ??
        "This change was written down and then not made. Ask for it again."
    )
  return yes({
    kind: "done",
    value: change.next
      ? { done: outcome, next: change.next(read.data as never, outcome ?? "") }
      : { done: outcome, summary, details },
    approval: cardOf(one, asker.tools.now()),
  })
}

/** The most that a model is given of one answer. Everything it reads is paid for again in each later step. */
const MOST_LETTERS = 40_000

const isChart = (name: string, value: unknown): value is Chart =>
  name === "chart_draw" && typeof value === "object"

/** An outcome as a model reads it. */
export function forModel(name: string, { value }: Outcome): string {
  const text = JSON.stringify(
    isChart(name, value) ? chartSummary(value) : value
  )
  return text.length <= MOST_LETTERS
    ? text
    : `${text.slice(0, MOST_LETTERS)}\n[Cut off here. Ask for less to see the rest.]`
}
