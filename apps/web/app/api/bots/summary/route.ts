import { KalshiRest } from "@ktrader/kalshi/rest"

import { route } from "../../../../server/http"
import { sharedLimiter } from "../../../../server/limits"
import { systemDocuments } from "../../../../server/storage"
import { botTools } from "../../bot/tools"
import { readBotsSummary } from "./summary"

/** What every bot made is counted from its fills. */
export const maxDuration = 60

const often = sharedLimiter({
  name: "bots-summary",
  most: 30,
  withinMs: 60_000,
  now: () => Date.now(),
  store: systemDocuments,
})

// Kept between requests: it remembers how much may be asked.
const rest = new KalshiRest()

/** The bots with real money and the main paper bot in a few numbers, a `BotsSummary`, for the widgets of `apps/widget`. */
export const GET = route(
  { feature: "practice_bot", widgets: true, limit: { by: often } },
  async ({ viewer }) => readBotsSummary(await botTools("paper", viewer), rest)
)
