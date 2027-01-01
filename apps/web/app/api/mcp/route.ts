import { agentOfRequest } from "../../../server/capabilities/agent-name"
import { answerMcp } from "../../../server/capabilities/mcp"
import { programsOften } from "../../../server/capabilities/often"
import { openTools } from "../../../server/capabilities/tools"
import { route } from "../../../server/http"

/** A backtest over many days takes the longest, also as a job: that goes on in the function that answered. */
export const maxDuration = 800

/** The capabilities for other agents, by the Model Context Protocol. */
export const POST = route(
  {
    feature: "signed_in",
    changes: true,
    programs: true,
    limit: { by: programsOften },
  },
  ({ request, viewer, body }) =>
    answerMcp(body, {
      viewer,
      tools: openTools(viewer),
      via: "mcp",
      conversation: null,
      ...agentOfRequest(request),
    })
)
