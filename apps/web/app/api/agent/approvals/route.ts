import { shape } from "@ktrader/db/check"
import { isId } from "@ktrader/db/check"

import { senderOf } from "../../../../lib/owner/sender"
import {
  approve,
  listCards,
  refuseIt,
} from "../../../../server/capabilities/approve"
import { no } from "../../../../server/capabilities/handler"
import { openTools } from "../../../../server/capabilities/tools"
import { route } from "../../../../server/http"

/** The one look at the locked weeks replays them all. */
export const maxDuration = 300

/** What waits for the owner, and what came of the last ones. */
export const GET = route({ feature: "signed_in" }, async ({ viewer }) => ({
  ok: true,
  value: { approvals: await listCards({ viewer, tools: openTools(viewer) }) },
}))

const isAnswer = shape<{ id: string; approves: boolean }>({
  id: isId,
  approves: (value): value is boolean => typeof value === "boolean",
})

/** The buttons of a card. Only a page of this app, with the owner's session, gets this far. */
export const POST = route(
  { feature: "signed_in", changes: true, body: isAnswer },
  ({ request, viewer, body: { id, approves } }) => {
    if (senderOf(request.headers) !== "this_site")
      return no(
        403,
        "not_a_page",
        "Only the owner can answer this, on ktrader's own pages."
      )
    const context = { viewer, tools: openTools(viewer) }
    return approves
      ? approve(id, "button", context)
      : refuseIt(id, "button", context)
  }
)
