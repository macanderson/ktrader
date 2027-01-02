import { connectStella } from "@ktrader/agent/stella"
import { getDocuments } from "@ktrader/db"

import { senderOf } from "../../../../lib/owner/sender"
import { isTurnAsked } from "../../../../lib/agent/conversation"
import { askersOf, connectAgent } from "../../../../server/agent/provider"
import { agentSettings } from "../../../../server/agent/settings"
import { keepingAnswer } from "../../../../server/agent/kept-answer"
import { turnStream } from "../../../../server/agent/stream"
import { answerMessage } from "../../../../server/agent/turn"
import { no } from "../../../../server/capabilities/handler"
import { openTools } from "../../../../server/capabilities/tools"
import { route } from "../../../../server/http"
import { sharedLimiter } from "../../../../server/limits"
import { waitUntil } from "../../../../server/running"

export const maxDuration = 300

/** The whole conversation comes along with each message. */
const MOST_BYTES = 600_000

const often = sharedLimiter({
  name: "agent",
  most: 20,
  withinMs: 60_000,
  now: () => Date.now(),
  store: getDocuments,
})

/**
 * One message to the agent. The answer is a stream of server-sent events: `TurnSent`. The
 * message can change what the bots do, so only the owner's own page gets this far.
 */
export const POST = route(
  {
    feature: "signed_in",
    changes: true,
    mostBytes: MOST_BYTES,
    body: isTurnAsked,
    limit: { by: often },
  },
  async ({ request, viewer, body }) => {
    if (senderOf(request.headers) !== "this_site")
      return no(
        403,
        "not_a_page",
        "Only the owner can talk to the agent, on ktrader's own pages."
      )
    const read = agentSettings(process.env)
    if (!read.ok) return no(503, "agent_off", read.problem)
    const { settings } = read
    const tools = openTools(viewer)
    const connected = await connectAgent({ ...tools, viewer }, body)
    if (!connected.ok) return connected
    const { stream, work } = turnStream((show, signal) =>
      keepingAnswer(body, { viewer, tools }, { show, signal }, (send) =>
        answerMessage(
          body,
          { viewer, tools },
          {
            stella: connectStella({
              url: settings.stellaUrl,
              token: settings.stellaToken,
            }),
            askers: askersOf(connected.value, { ...tools, viewer }),
            limitUsd: settings.limitUsd,
            send,
            signal,
          }
        )
      )
    )
    // A change that began is carried out to its end, also when the page is closed.
    waitUntil(work)
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    })
  }
)
