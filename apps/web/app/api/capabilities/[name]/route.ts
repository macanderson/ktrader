import { invoke } from "../../../../server/capabilities/invoke"
import { programsOften } from "../../../../server/capabilities/often"
import { openTools } from "../../../../server/capabilities/tools"
import { isObject, route } from "../../../../server/http"

/** A backtest over many days takes the longest. */
export const maxDuration = 300

/**
 * Uses one capability. What changes something is only written down here and waits for the
 * owner: the answer then says `asked`.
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
    })
)
