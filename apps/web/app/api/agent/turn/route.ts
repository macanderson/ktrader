import { type Candidate, catalog, type Offer } from "@ktrader/agent/models"
import { openRouter } from "@ktrader/agent/openrouter"
import { connectStella } from "@ktrader/agent/stella"
import { getDocuments } from "@ktrader/db"
import { waitUntil } from "@vercel/functions"

import { senderOf } from "../../../../lib/owner/sender"
import {
  isTurnAsked,
  type TurnSent,
} from "../../../../server/agent/conversation"
import { agentSettings } from "../../../../server/agent/settings"
import { answerMessage } from "../../../../server/agent/turn"
import { no } from "../../../../server/capabilities/handler"
import { openTools } from "../../../../server/capabilities/tools"
import { route } from "../../../../server/http"
import { sharedLimiter } from "../../../../server/limits"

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

/** Kept between messages: it reads OpenRouter's prices once an hour. */
let offers: {
  of: readonly Candidate[]
  read: () => Promise<readonly Offer[]>
} | null = null
const offersOf = (candidates: readonly Candidate[]) => {
  if (JSON.stringify(offers?.of) !== JSON.stringify(candidates))
    offers = {
      of: candidates,
      read: catalog(candidates, { now: () => Date.now() }),
    }
  return offers?.read ?? (() => Promise.resolve([]))
}

/**
 * One message to the agent. The answer is a stream of server-sent events: `TurnSent`. The
 * message can approve what waits on a card, so only the owner's own page gets this far.
 */
export const POST = route(
  {
    feature: "signed_in",
    changes: true,
    mostBytes: MOST_BYTES,
    body: isTurnAsked,
    limit: { by: often },
  },
  ({ request, viewer, body }) => {
    if (senderOf(request.headers) !== "this_site")
      return no(
        403,
        "not_a_page",
        "Only the owner can talk to the agent, on ktrader's own pages."
      )
    const read = agentSettings(process.env)
    if (!read.ok) return no(503, "agent_off", read.problem)
    const { settings } = read
    const gone = new AbortController()
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: TurnSent): void => {
          if (!gone.signal.aborted)
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
            )
        }
        const work = answerMessage(
          body,
          { viewer, tools: openTools(viewer) },
          {
            stella: connectStella({
              url: settings.stellaUrl,
              token: settings.stellaToken,
            }),
            ask: openRouter({ key: settings.openRouterKey }),
            offers: offersOf(settings.candidates),
            limitUsd: settings.limitUsd,
            send,
            signal: gone.signal,
          }
        )
          .catch(() => {
            send({
              type: "end",
              ok: false,
              text: "The storage did not answer. Look at the card before you try again.",
              costUsd: 0,
              models: [],
            })
          })
          .finally(() => {
            if (!gone.signal.aborted) controller.close()
          })
        // What the owner approved is carried out to its end, also when the page is closed.
        waitUntil(work)
      },
      cancel() {
        gone.abort()
      },
    })
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    })
  }
)
