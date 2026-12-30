/**
 * The owner's yes and no. Only two routes import this: the one behind the buttons of the
 * app and the one that reads the owner's own message. Both need the owner's session and
 * refuse the token that programs use. `boundary.test.ts` holds the list.
 *
 * A yes is for what the owner saw: `carry.ts` refuses when that is different by now.
 */
import {
  type AnsweredBy,
  type Approval,
  type ApprovalCard,
  cardOf,
  decline,
} from "@ktrader/capabilities/approval"

import type { Answer } from "../http"

import { carry } from "./carry"
import { type Context, no, yes } from "./handler"
import { personProblem } from "./may-call"
import { approvalWith, changeApprovals, readApprovals } from "./store"

const OVER = no(
  409,
  "not_waiting",
  "This does not wait for an answer any more. Ask for it again."
)
/** Does what the owner said yes to. The answer says what came of it, also when that is a refusal. */
export async function approve(
  id: string,
  by: AnsweredBy,
  context: Context
): Promise<Answer<ApprovalCard>> {
  const { tools, viewer } = context
  const one = await carry(
    id,
    {
      by,
      problemOf: (name, input) =>
        personProblem(name, input, { viewer, now: tools.now() }),
    },
    context
  )
  return one === null ? OVER : yes(cardOf(one, tools.now()))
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
