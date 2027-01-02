import { isObject, route } from "../../../../server/http"
import { sharedLimiter } from "../../../../server/limits"
import { systemDocuments } from "../../../../server/storage"
import { samplesAllowed } from "../../../journal/sources"

import { sendCommand, takesRiskAway } from "../service"
import { onAskedBot } from "../tools"

/** A person at the page never gives this many. */
const COMMANDS_A_MINUTE = 30
/** All browser tests are one account at one address. Only their server reads made-up records. */
const TEST_COMMANDS_A_MINUTE = 1_000

const often = sharedLimiter({
  name: "commands",
  most: samplesAllowed() ? TEST_COMMANDS_A_MINUTE : COMMANDS_A_MINUTE,
  withinMs: 60_000,
  now: () => Date.now(),
  store: systemDocuments,
})

/**
 * One command of `BotCommand` for the bot that the address names. It is written to the
 * bot's list of commands first and then changes a document. No order is placed here: the
 * bot reads the document and acts on it. What only takes risk away (`takesRiskAway`),
 * such as a stop, is never held up, however often it is asked for.
 */
export const POST = route(
  {
    feature: "practice_bot",
    changes: true,
    body: isObject,
    limit: { by: often, spares: ({ kind }) => takesRiskAway(kind) },
  },
  ({ viewer, query, body }) =>
    onAskedBot(query, viewer, (tools) => sendCommand(tools, body, "page"))
)
