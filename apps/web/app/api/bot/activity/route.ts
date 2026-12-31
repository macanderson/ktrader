import { route } from "../../../../server/http"

import { readActivity } from "../service"
import { onAskedBot } from "../tools"

/** The newest lines of the bot's live log. One read from file storage. */
export const GET = route({ feature: "practice_bot" }, ({ viewer, query }) =>
  onAskedBot(query, viewer, (tools) => readActivity(tools))
)
