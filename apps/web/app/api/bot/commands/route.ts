import { getDocuments } from "@ktrader/db"

import { isObject, route } from "../../../../server/http"
import { sharedLimiter } from "../../../../server/limits"

import { sendCommand, takesRiskAway } from "../service"
import { botTools } from "../tools"

/** A person at the page never gives this many. */
const COMMANDS_A_MINUTE = 30

const often = sharedLimiter({
  name: "commands",
  most: COMMANDS_A_MINUTE,
  withinMs: 60_000,
  now: () => Date.now(),
  store: getDocuments,
})

/**
 * Arm, disarm, stop now or new limits. Each is one change of the bot's control
 * document, written to the list of commands first. No order is placed here:
 * the bot reads the document and acts on it. Disarming and stopping are never
 * held up, however often they are asked for.
 */
export const POST = route(
  {
    feature: "practice_bot",
    changes: true,
    body: isObject,
    limit: { by: often, spares: ({ kind }) => takesRiskAway(kind) },
  },
  async ({ viewer, body }) => sendCommand(await botTools(viewer), body)
)
