import { isMessageAsked } from "../../../../lib/agent/conversation"
import type { MessageTaken } from "../../../../lib/agent/queue"
import { senderOf } from "../../../../lib/owner/sender"
import { chatsOf } from "../../../../server/agent/chats"
import { deployedRunner, goOn } from "../../../../server/agent/deployed"
import { no, yes } from "../../../../server/capabilities/handler"
import { route } from "../../../../server/http"
import { sharedLimiter } from "../../../../server/limits"
import { systemDocuments } from "../../../../server/storage"

/** On Vercel the answer has this long. On our server nothing cuts it off. */
export const maxDuration = 800

/** A conversation from before the server kept them comes along with its next message. */
const MOST_BYTES = 600_000

const often = sharedLimiter({
  name: "agent",
  most: 20,
  withinMs: 60_000,
  now: () => Date.now(),
  store: systemDocuments,
})

/**
 * One message to the agent. It is written down and answered from then on, whoever waits. While an
 * answer runs it waits for the end of that, or interrupts it (`when`). The reply says only that:
 * `/api/agent/chat` has the answer. Sent again with the same id it is still one
 * message. It can change what the bots do, so only the owner's own page gets this far.
 */
export const POST = route(
  {
    feature: "signed_in",
    changes: true,
    mostBytes: MOST_BYTES,
    body: isMessageAsked,
    limit: { by: often },
  },
  async ({ request, viewer, body }) => {
    if (senderOf(request.headers) !== "this_site")
      return no(
        403,
        "not_a_page",
        "Only the owner can talk to K Agent, on ktrader's own pages."
      )
    const runner = deployedRunner(viewer)
    // Whoever has no key yet hears it at once, and nothing is saved.
    const connected = await runner.connect(body)
    if (!connected.ok) return connected
    const { store, now } = runner.tools
    const begun = await chatsOf(store, viewer).begin(body, now())
    if (!begun.ok)
      return no(
        409,
        "full",
        "Too many messages wait already. Remove one, or wait for K Agent."
      )
    const { work, state, queue } = begun
    if (work) goOn(work, runner)
    return yes<MessageTaken>({
      ...{ conversation: body.conversation, turn: body.id, state, queue },
    })
  }
)
