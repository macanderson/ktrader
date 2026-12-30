/**
 * Carries a change out, once, and writes down what came of it. Only two files import this,
 * and `boundary.test.ts` holds the list: `approve.ts`, for what the owner said yes to, and
 * `invoke.ts`, for a change that an agent makes itself. Each brings its own check of who
 * asks, so a change that needs a yes is refused here too when no person gave one.
 *
 * It prepares the change again first. When anything it rests on is different from what was
 * written down, nothing happens and it has to be asked anew.
 */
import {
  type AnsweredBy,
  type Approval,
  settle,
  take,
} from "@ktrader/capabilities/approval"
import { CAPABILITIES, type ChangeName } from "@ktrader/capabilities/registry"

import { logError } from "../log"

import { mayUse } from "./access"
import type { Change, Context } from "./handler"
import { CHANGES } from "./handlers"
import { approvalWith, changeApprovals } from "./store"

const CHANGED =
  "Something that this rests on has changed since it was asked, so nothing was done. Ask for it again to see how it stands now."
const UNKNOWN =
  "The storage did not answer while this was carried out. It may or may not have happened: look before you ask for it again."

export interface Carrying {
  /** How the owner said yes. Null for an agent that needs none. */
  by: AnsweredBy | null
  /** Why whoever stands behind this may not make the change. Null when they may. */
  problemOf(
    name: ChangeName,
    input: Readonly<Record<string, unknown>>
  ): string | null
}

/** The entry with what came of it. Null when it does not wait any more. */
export async function carry(
  id: string,
  { by, problemOf }: Carrying,
  context: Context
): Promise<Approval | null> {
  const { tools, viewer } = context
  const claim = tools.newId()
  const now = tools.now()
  let taken: Approval | null = null
  await changeApprovals(tools.store, viewer, (approvals) => {
    const next = take(approvals, id, { claim, by, now })
    taken = next && approvalWith(next, id)
    return next
  })
  // Assigned in the callback above, which the type checker does not follow.
  const one = taken as Approval | null
  if (one === null) return null

  const { ok, outcome } = await carryOut(one, problemOf, context).catch(
    (error: unknown) => {
      logError(`carrying out "${one.capability}"`, error)
      return { ok: false, outcome: UNKNOWN }
    }
  )
  await changeApprovals(tools.store, viewer, (approvals) =>
    settle(approvals, id, { claim, ok, outcome })
  ).catch((error: unknown) => {
    // It happened all the same. The list keeps it as one that nobody heard back from.
    logError("writing down what came of a change", error)
  })
  return settle([one], id, { claim, ok, outcome })[0] ?? one
}

async function carryOut(
  one: Approval,
  problemOf: Carrying["problemOf"],
  context: Context
): Promise<{ ok: boolean; outcome: string }> {
  const { needs, input } = CAPABILITIES[one.capability]
  // An older version of the app may have written it down.
  const read = input.safeParse(one.input)
  if (!read.success || !Object.hasOwn(CHANGES, one.capability))
    return { ok: false, outcome: CHANGED }
  if (!mayUse(context.viewer, needs))
    return { ok: false, outcome: "This account does not include this." }
  const name = one.capability as ChangeName
  const problem = problemOf(name, read.data as Record<string, unknown>)
  if (problem !== null) return { ok: false, outcome: problem }
  const change = CHANGES[name] as Change<typeof name>
  const plan = await change.prepare(read.data as never, context)
  if (!plan.ok) return { ok: false, outcome: plan.refusal.error }
  const { summary, details } = plan.value
  if (
    JSON.stringify([summary, details]) !==
    JSON.stringify([
      one.summary,
      one.details.map(({ label, value }) => ({ label, value })),
    ])
  )
    return { ok: false, outcome: CHANGED }
  const answer = await change.run(read.data as never, context)
  return answer.ok
    ? { ok: true, outcome: answer.value }
    : { ok: false, outcome: answer.refusal.error }
}
