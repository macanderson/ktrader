import { STREAM_HEADERS } from "@ktrader/live/sse"

import { isChatId, parsePlace } from "../../../../lib/agent/conversation"
import { chatsOf } from "../../../../server/agent/chats"
import { deployedRunner, goOn } from "../../../../server/agent/deployed"
import { followChat } from "../../../../server/agent/follow"
import { eventLine } from "../../../../server/agent/turn"
import { route } from "../../../../server/http"
import { whileRead } from "../../../../server/running"

export const maxDuration = 300
/** Less than `maxDuration`. The page connects again by itself, and the session is checked again. */
const LIFETIME_MS = 280_000

/**
 * Follows a conversation as server-sent events: `ChatSent`. `?conversation=` names it, or it is
 * the one that the owner last wrote in. `?after=` is the id of the last event that the page has.
 * Without such a conversation it says `none`: nobody has written yet, which is no error.
 */
export const GET = route(
  { feature: "signed_in" },
  async ({ request, viewer, query }) => {
    const runner = deployedRunner(viewer)
    const { store, now } = runner.tools
    const chats = chatsOf(store, viewer)
    const id = query.get("conversation") ?? (await chats.latestChat())
    const chat = isChatId(id) ? await chats.loadChat(id) : null
    if (!chat)
      return new Response(eventLine({ type: "none" }), {
        headers: STREAM_HEADERS,
      })
    const stream = followChat({
      chats,
      chat,
      from: parsePlace(query.get("after")),
      signal: whileRead(request),
      lifetimeMs: LIFETIME_MS,
      now,
      revive: (key) => goOn(key, runner),
    })
    return new Response(stream, { headers: STREAM_HEADERS })
  }
)
