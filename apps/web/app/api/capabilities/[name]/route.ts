import { agentOfRequest } from "../../../../server/capabilities/agent-name"
import { httpVia, logHttpStop } from "../../../../server/capabilities/door"
import { invoke } from "../../../../server/capabilities/invoke"
import { programsOften } from "../../../../server/capabilities/often"
import { openTools } from "../../../../server/capabilities/tools"
import { isObject, MOST_CAPABILITY_BYTES, route } from "../../../../server/http"

/** A backtest over many days takes the longest, also as a job: that goes on in the function that answered. */
export const maxDuration = 800

/**
 * Uses one capability. A change happens at once and is written down.
 */
export const POST = route(
  {
    feature: "signed_in",
    changes: true,
    mostBytes: MOST_CAPABILITY_BYTES,
    programs: "http",
    body: isObject,
    limit: { by: programsOften },
    onStop: logHttpStop,
  },
  ({ request, viewer, params, body }) =>
    invoke(params.name ?? "", body, {
      viewer,
      tools: openTools(viewer),
      via: httpVia(request),
      conversation: null,
      ...agentOfRequest(request),
    })
)
