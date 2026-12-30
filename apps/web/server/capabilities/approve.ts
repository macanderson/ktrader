/**
 * The owner's yes and no. Only two routes import this: the one behind the buttons of the
 * app and the one that reads the owner's own message. Both need the owner's session and
 * refuse the token that programs use. `boundary.test.ts` holds the list.
 *
 * A yes is for what the owner saw. So the change is prepared again first, and when
 * anything it rests on is different by now, nothing happens and it has to be asked anew.
 */
import {
  type AnsweredBy,
  type Approval,
  type ApprovalCard,
  cardOf,
  decline,
  settle,
  take,
} from "@ktrader/capabilities/approval"
import { CAPABILITIES, type ChangeName } from "@ktrader/capabilities/registry"

import type { Answer } from "../http"
import { logError } from "../log"

import { mayUse } from "./access"
import { type Change, type Context, no, yes } from "./handler"
import { CHANGES } from "./handlers"
import { personProblem } from "./may-call"
import { approvalWith, changeApprovals, readApprovals } from "./store"

const OVER = no(
  409,
  "not_waiting",
  "This does not wait for an answer any more. Ask for it again."
)
const CHANGED =
  "Something that this rests on has changed since it was asked, so nothing was done. Ask for it again to see how it stands now."
const UNKNOWN =
  "The storage did not answer while this was carried out. It may or may not have happened: look before you ask for it again."

/** Does what the owner said yes to. The answer says what came of it, also when that is a refusal. */
export async function approve(
  id: string,
  by: AnsweredBy,
  context: Context
): Promise<Answer<ApprovalCard>> {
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
  if (one === null) return OVER

  const { ok, outcome } = await carryOut(one, context).catch(
    (error: unknown) => {
      logError(`carrying out "${one.capability}"`, error)
      return { ok: false, outcome: UNKNOWN }
    }
  )
  const settled = settle([one], id, { claim, ok, outcome })[0] ?? one
  await changeApprovals(tools.store, viewer, (approvals) =>
    settle(approvals, id, { claim, ok, outcome })
  ).catch((error: unknown) => {
    // It happened all the same. The list keeps it as one that nobody heard back from.
    logError("writing down what came of an approval", error)
  })
  return yes(cardOf(settled, tools.now()))
}

async function carryOut(
  one: Approval,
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
  const problem = personProblem(name, read.data as Record<string, unknown>, {
    viewer: context.viewer,
    now: context.tools.now(),
  })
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

export async function refuseIt(
  id: string,
  by: AnsweredBy,
  { tools, viewer }: Context
): Promise<Answer<ApprovalCard>> {
  const now = tools.now()
  let declined: Approval | null = null
  await changeApprovals(tools.store, viewer, (approvals) => {
    const next = decline(approvals, id, { by, now })
    declined = next && approvalWith(next, id)
    return next
  })
  const one = declined as Approval | null
  return one === null ? OVER : yes(cardOf(one, now))
}

/** The newest requests as cards, newest first. */
export async function listCards(
  { tools, viewer }: Context,
  most = 30
): Promise<ApprovalCard[]> {
  const now = tools.now()
  return (await readApprovals(tools.store, viewer))
    .slice(-most)
    .reverse()
    .map((one) => cardOf(one, now))
}
