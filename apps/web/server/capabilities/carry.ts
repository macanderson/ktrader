/**
 * Carries a change out, once, and writes down what came of it. Only `invoke.ts` imports
 * this, and `boundary.test.ts` holds that.
 *
 * It prepares the change again first. When anything it rests on is different from what was
 * written down, nothing happens and it has to be asked anew.
 */
import { type Approval, settle, take } from "@ktrader/capabilities/approval"
import {
  CAPABILITIES,
  type ChangeName,
  isCapabilityName,
} from "@ktrader/capabilities/registry"

import { logError } from "../log"
import { hasOtherRecord, isOnRecord, recorded } from "../record/account"

import { mayUse } from "./access"
import { agentOf, type Change, type ChangeContext } from "./handler"
import { CHANGES } from "./handlers"
import { approvalWith, changeApprovals } from "./store"

const CHANGED =
  "Something that this rests on has changed since it was asked, so nothing was done. Ask for it again to see how it stands now."
export const UNKNOWN =
  "The storage did not answer while this was carried out. It may or may not have happened: look before you ask for it again."

/** The entry with what came of it. Null when it does not wait any more. */
export async function carry(
  id: string,
  context: ChangeContext
): Promise<Approval | null> {
  const { tools, viewer } = context
  const claim = tools.newId()
  const now = tools.now()
  let taken: Approval | null = null
  await changeApprovals(tools.store, viewer, (approvals) => {
    const next = take(approvals, id, { claim, now })
    taken = next && approvalWith(next, id)
    return next
  })
  // Assigned in the callback above, which the type checker does not follow.
  const one = taken as Approval | null
  if (one === null) return null

  const { ok, outcome } = await carryOut(one, context).catch(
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
  context: ChangeContext
): Promise<{ ok: boolean; outcome: string }> {
  // An older version of the app may have written it down.
  if (!isCapabilityName(one.capability)) return { ok: false, outcome: CHANGED }
  const { needs, input } = CAPABILITIES[one.capability]
  const read = input.safeParse(one.input)
  if (!read.success || !Object.hasOwn(CHANGES, one.capability))
    return { ok: false, outcome: CHANGED }
  if (!mayUse(context.viewer, needs))
    return { ok: false, outcome: "This account does not include this." }
  const name = one.capability as ChangeName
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
  const run = () =>
    change.run(read.data as never, { ...context, change: one.id })
  const answer = hasOtherRecord(name)
    ? await run()
    : await recorded(
        { ...context.tools, viewer: context.viewer },
        agentOf({ ...context, change: one.id }),
        name,
        // The others can hold a whole strategy or a task in words: the log of changes has them.
        isOnRecord(name) ? one.input : undefined,
        run
      )
  return answer.ok
    ? { ok: true, outcome: answer.value }
    : { ok: false, outcome: answer.refusal.error }
}
