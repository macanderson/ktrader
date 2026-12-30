/**
 * The one way in for the agent, MCP, the CLI and any other program: checks the name, the
 * account and the input, and answers. A capability that changes something only gets a
 * request written down here. Nothing in this file can carry one out: that is
 * `approve.ts`, and `boundary.test.ts` sees to it that no program's way in imports it.
 */
import {
  type ApprovalCard,
  type Approval,
  ask,
  cardOf,
} from "@ktrader/capabilities/approval"
import { type Chart, chartSummary } from "@ktrader/capabilities/chart"
import { inputProblems } from "@ktrader/capabilities/capability"
import {
  CAPABILITIES,
  isCapabilityName,
  isChange,
} from "@ktrader/capabilities/registry"

import type { Answer } from "../http"

import { mayUse } from "./access"
import { type Change, type Context, no, type Reader, yes } from "./handler"
import { CHANGES, READERS } from "./handlers"
import { agentProblem } from "./may-call"
import { changeApprovals } from "./store"

export interface Asker extends Context {
  via: Approval["via"]
  /** The conversation in the app. Null for the other ways. */
  conversation: string | null
}

export type Outcome =
  | { kind: "done"; value: unknown }
  /** Written down for the owner. Nothing has happened. */
  | { kind: "asked"; approval: ApprovalCard }

export async function invoke(
  name: string,
  sent: unknown,
  asker: Asker
): Promise<Answer<Outcome>> {
  if (!isCapabilityName(name))
    return no(404, "no_capability", `There is no capability called ${name}.`)
  const { needs, input } = CAPABILITIES[name]
  if (!mayUse(asker.viewer, needs))
    return no(
      403,
      "not_allowed",
      "This account does not include this part of ktrader."
    )
  const read = input.safeParse(sent ?? {})
  if (!read.success) return no(400, "bad_input", inputProblems(read.error))

  const refused = agentProblem(name, read.data as Record<string, unknown>, {
    viewer: asker.viewer,
    via: asker.via,
    now: asker.tools.now(),
    asking: isChange(name),
  })
  if (refused) return refused

  // The type of each input belongs to its handler, and the lookup by name loses that.
  if (!isChange(name)) {
    const reader = READERS[name] as Reader<typeof name>
    const answer = await reader(read.data as never, asker)
    return answer.ok ? yes({ kind: "done", value: answer.value }) : answer
  }
  const change = CHANGES[name] as Change<typeof name>
  const plan = await change.prepare(read.data as never, asker)
  if (!plan.ok) return plan
  if (asker.tools.store.kind === "memory")
    return no(
      503,
      "no_file_storage",
      "There is no file storage, so nothing can be written down for approval. Connect a Blob store and deploy again."
    )
  const askedTs = asker.tools.now()
  const id = asker.tools.newId()
  let made: Approval | undefined
  await changeApprovals(asker.tools.store, asker.viewer, (approvals) => {
    const next = ask(approvals, {
      id,
      capability: name,
      input: read.data as Record<string, unknown>,
      ...plan.value,
      via: asker.via,
      conversation: asker.conversation,
      askedTs,
    })
    made = next.find((one) => one.id === id)
    return next
  })
  if (!made) throw new Error("A request for approval was not written down.")
  return yes({ kind: "asked", approval: cardOf(made, askedTs) })
}

/** The most that a model is given of one answer. Everything it reads is paid for again in each later step. */
const MOST_LETTERS = 40_000

const isChart = (name: string, value: unknown): value is Chart =>
  name === "chart_draw" && typeof value === "object"

/** An outcome as a model reads it. */
export function forModel(name: string, outcome: Outcome): string {
  if (outcome.kind === "asked") {
    const { title, summary, details, via } = outcome.approval
    return JSON.stringify({
      state: "waiting for the owner",
      done: "Nothing yet. Only the owner can approve this.",
      asked: title,
      summary,
      details,
      next:
        via === "app"
          ? "The owner sees a card with these details. Ask in one sentence whether to go ahead, and end your turn."
          : "Tell the owner to open the agent in ktrader, in the browser, and to approve it there within 10 minutes.",
    })
  }
  const { value } = outcome
  const text = JSON.stringify(
    isChart(name, value) ? chartSummary(value) : value
  )
  return text.length <= MOST_LETTERS
    ? text
    : `${text.slice(0, MOST_LETTERS)}\n[Cut off here. Ask for less to see the rest.]`
}
