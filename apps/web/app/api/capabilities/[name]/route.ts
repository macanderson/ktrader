import { agentOfRequest } from "../../../../server/capabilities/agent-name"
import { invoke } from "../../../../server/capabilities/invoke"
import { programsOften } from "../../../../server/capabilities/often"
import { openTools } from "../../../../server/capabilities/tools"
import { isObject, route } from "../../../../server/http"

/** A backtest over many days takes the longest, also as a job: that goes on in the function that answered. */
export const maxDuration = 800

/**
 * Uses one capability. A change happens at once and is written down.
 */
export const POST = route(
  {
    feature: "signed_in",
    changes: true,
    programs: true,
    body: isObject,
    limit: { by: programsOften },
  },
  ({ request, viewer, params, body }) =>
    invoke(params.name ?? "", body, {
      viewer,
      tools: openTools(viewer),
      via: request.headers.get("x-ktrader-client") === "cli" ? "cli" : "http",
      conversation: null,
      ...agentOfRequest(request),
    })
)
