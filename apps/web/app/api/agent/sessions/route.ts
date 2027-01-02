import { senderOf } from "../../../../lib/owner/sender"
import { no } from "../../../../server/capabilities/handler"
import { openTools } from "../../../../server/capabilities/tools"
import {
  archiveSession,
  branchConversation,
  deleteSession,
  keepConversation,
  listSessions,
  sendToCoding,
  setSessionTopic,
  stopCoding,
} from "../../../../server/agent/session-list"
import {
  isSessionChange,
  sessionsAsked,
} from "../../../../server/agent/session-requests"
import { route } from "../../../../server/http"
import { sharedLimiter } from "../../../../server/limits"
import { systemDocuments } from "../../../../server/storage"

/** A conversation that only the browser had comes along whole. */
const MOST_BYTES = 600_000

const often = sharedLimiter({
  name: "agent-sessions",
  most: 120,
  withinMs: 60_000,
  now: () => Date.now(),
  store: systemDocuments,
})

/** The list in the agent's drawer, a part at a time: `SessionsShown`. */
export const GET = route(
  { feature: "signed_in" },
  async ({ query, viewer }) => ({
    ok: true,
    value: await listSessions(sessionsAsked(query), {
      viewer,
      tools: openTools(viewer),
    }),
  })
)

/** One change of the list: `SessionChange`. Each says in a sentence what came of it. */
export const POST = route(
  {
    feature: "signed_in",
    changes: true,
    mostBytes: MOST_BYTES,
    body: isSessionChange,
    limit: { by: often },
  },
  ({ request, viewer, body }) => {
    if (senderOf(request.headers) !== "this_site")
      return no(
        403,
        "not_a_page",
        "Only the owner can change the sessions, on ktrader's own pages."
      )
    const context = { viewer, tools: openTools(viewer) }
    switch (body.do) {
      case "archive":
        return archiveSession(body, body.archived, context)
      case "topic":
        return setSessionTopic(body, body.topic, context)
      case "delete":
        return deleteSession(body, context)
      case "branch":
        return branchConversation(body.id, body.after, body.to, context)
      case "keep":
        return keepConversation(body.id, body.said, context)
      case "send":
        return sendToCoding(body.id, body.text, context)
      case "stop":
        return stopCoding(body.id, context)
    }
  }
)
