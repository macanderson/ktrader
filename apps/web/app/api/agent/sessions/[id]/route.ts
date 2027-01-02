import {
  readCodingShown,
  readConversation,
} from "../../../../../server/agent/session-list"
import { codingPart } from "../../../../../server/agent/session-requests"
import { openTools } from "../../../../../server/capabilities/tools"
import { route } from "../../../../../server/http"

/** A page shows this many messages at first. `turns` asks for more. */
const TURNS = 30
const MOST_TURNS = 500

/** One session: `Transcript` of a conversation, or `CodingShown` with `kind=coding`. */
export const GET = route(
  { feature: "signed_in" },
  ({ query, viewer, params }) => {
    const { id = "" } = params
    const context = { viewer, tools: openTools(viewer) }
    if (query.get("kind") === "coding")
      return readCodingShown(id, codingPart(query), context)
    const turns = Math.trunc(Number(query.get("turns") ?? TURNS)) || TURNS
    return readConversation(
      id,
      Math.min(Math.max(turns, 1), MOST_TURNS),
      context
    )
  }
)
