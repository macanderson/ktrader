import { getDocuments } from "@ktrader/db"

import { askedSide } from "../../../bot/side"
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
 * Arm, disarm, stop now or new limits, for the bot that the address names.
 * Each is one change of its control document, written to its list of commands
 * first. No order is placed here:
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
  async ({ viewer, query, body }) =>
    sendCommand(await botTools(askedSide(query), viewer), body, "page")
)
