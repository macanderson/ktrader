import { isObject, route } from "../../../server/http"
import { sharedLimiter } from "../../../server/limits"
import { systemDocuments } from "../../../server/storage"
import { botTools } from "../bot/tools"
import { changeBots } from "./changes"
import { readBots } from "./list"

/** The newest run of every bot is counted from its fills, and a long list has many. */
export const maxDuration = 60

const often = sharedLimiter({
  name: "bots",
  // The button for the missing paper bots makes one for each strategy version in one go.
  most: 120,
  withinMs: 60_000,
  now: () => Date.now(),
  store: systemDocuments,
})

/** All bots: how each one is, its share of the capital, and what its newest run made. */
export const GET = route({ feature: "practice_bot" }, async ({ viewer }) =>
  readBots(await botTools("paper", viewer))
)

/** One change of the list, a `BotListChange`. */
export const POST = route(
  {
    feature: "practice_bot",
    changes: true,
    body: isObject,
    limit: { by: often, spares: ({ kind }) => kind === "put_away" },
  },
  async ({ viewer, body }) =>
    changeBots(await botTools("paper", viewer), body, "page")
)
