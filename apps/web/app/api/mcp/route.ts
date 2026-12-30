import { answerMcp } from "../../../server/capabilities/mcp"
import { programsOften } from "../../../server/capabilities/often"
import { openTools } from "../../../server/capabilities/tools"
import { route } from "../../../server/http"

/** A backtest over many days takes the longest. */
export const maxDuration = 300

/** The capabilities for other agents, by the Model Context Protocol. */
export const POST = route(
  {
    feature: "signed_in",
    changes: true,
    programs: true,
    limit: { by: programsOften },
  },
  ({ viewer, body }) =>
    answerMcp(body, {
      viewer,
      tools: openTools(viewer),
      via: "mcp",
      conversation: null,
    })
)
