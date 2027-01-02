import { isObject, route } from "../../../../../server/http"
import { recorded } from "../../../../../server/record/account"

import { deleteRun } from "../../service"
import { onAskedBot } from "../../tools"

/** Deletes a whole run on paper, `{runId}`. A run on an exchange is refused. */
export const POST = route(
  { feature: "practice_bot", changes: true, body: isObject },
  ({ viewer, query, body }) =>
    onAskedBot(query, viewer, (tools) =>
      recorded(tools, "page", "bot_run_delete", { runId: body.runId }, () =>
        deleteRun(tools, body)
      )
    )
)
