import { agentOfRequest } from "../../../server/capabilities/agent-name"
import { answerMcp, logMcpStop } from "../../../server/capabilities/mcp"
import { mcpOften } from "../../../server/capabilities/often"
import { openTools } from "../../../server/capabilities/tools"
import { MOST_CAPABILITY_BYTES, route } from "../../../server/http"

/** A backtest over many days takes the longest, also as a job: that goes on in the function that answered. */
export const maxDuration = 800

/** The capabilities for other agents, by the Model Context Protocol. */
export const POST = route(
  {
    feature: "signed_in",
    changes: true,
    mostBytes: MOST_CAPABILITY_BYTES,
    programs: "mcp",
    limit: { by: mcpOften },
    onStop: logMcpStop,
  },
  ({ request, viewer, body }) =>
    answerMcp(body, request.headers, {
      viewer,
      tools: openTools(viewer),
      via: "mcp",
      conversation: null,
      ...agentOfRequest(request),
    })
)
