import { isQueueAsked } from "../../../../lib/agent/queue"
import { senderOf } from "../../../../lib/owner/sender"
import { chatsOf } from "../../../../server/agent/chats"
import { deployedRunner, goOn } from "../../../../server/agent/deployed"
import { no, yes } from "../../../../server/capabilities/handler"
import { route } from "../../../../server/http"

/** On Vercel the answer that begins here has this long. On our server nothing cuts it off. */
export const maxDuration = 800

/**
 * Changes, removes, moves or sends the messages that wait for the end of an answer. Only whoever
 * the conversation belongs to can: `chatsOf`.
 */
export const POST = route(
  { feature: "signed_in", changes: true, body: isQueueAsked },
  async ({ request, viewer, body }) => {
    if (senderOf(request.headers) !== "this_site")
      return no(
        403,
        "not_a_page",
        "Only the owner can change what K Agent is told, on ktrader's own pages."
      )
    const runner = deployedRunner(viewer)
    const { store, now } = runner.tools
    const { conversation, ...step } = body
    const arranged = await chatsOf(store, viewer).arrange(
      conversation,
      step,
      now()
    )
    if (!arranged.ok)
      return arranged.why === "sent"
        ? no(409, "sent", "K Agent has this message already.")
        : no(404, "gone", "This message does not wait any more.")
    if (arranged.work) goOn(arranged.work, runner)
    return yes({ queue: arranged.queue })
  }
)
