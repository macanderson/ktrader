import { isObject, route } from "../../../../../server/http"

import { deleteRun } from "../../service"
import { onAskedBot } from "../../tools"

/** Deletes a whole run on paper, `{runId}`. A run on an exchange is refused. */
export const POST = route(
  { feature: "practice_bot", changes: true, body: isObject },
  ({ viewer, query, body }) =>
    onAskedBot(query, viewer, (tools) => deleteRun(tools, body))
)
