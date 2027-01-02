import { isStopAsked } from "../../../../lib/agent/conversation"
import { senderOf } from "../../../../lib/owner/sender"
import { chatsOf } from "../../../../server/agent/chats"
import { deployedRunner, goOn } from "../../../../server/agent/deployed"
import { no, yes } from "../../../../server/capabilities/handler"
import { route } from "../../../../server/http"

export const maxDuration = 60

/**
 * Ends an answer, from any page and any device of its owner. A change that began comes to its end first.
 * The messages that wait then wait until the owner sends them or goes on.
 */
export const POST = route(
  { feature: "signed_in", changes: true, body: isStopAsked },
  async ({ request, viewer, body }) => {
    if (senderOf(request.headers) !== "this_site")
      return no(
        403,
        "not_a_page",
        "Only the owner can stop K Agent, on ktrader's own pages."
      )
    const runner = deployedRunner(viewer)
    const key = { chat: body.conversation, turn: body.turn }
    const { store, now } = runner.tools
    if (!(await chatsOf(store, viewer).askToStop(key, now())))
      return no(404, "no_answer", "There is no such answer to stop.")
    // When its server is gone, this one writes the end.
    goOn(key, runner)
    return yes({ stopping: true })
  }
)
