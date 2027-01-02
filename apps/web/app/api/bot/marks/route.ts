import { route } from "../../../../server/http"
import { samplesAllowed } from "../../../journal/sources"
import { sampleMarkets } from "../mark-samples"
import { readPositionMarks } from "../marks"
import { onAskedBot } from "../tools"

/**
 * What the market and the coin say right now about the contracts that one bot holds, as
 * `bot_positions` tells it: both sides with their order book, the coin's price now and at
 * the buy, and the distance to the strike. A browser test gets made-up markets and asks
 * neither Kalshi nor Kraken.
 */
export const GET = route({ feature: "practice_bot" }, ({ viewer, query }) =>
  onAskedBot(query, viewer, (tools) =>
    readPositionMarks(tools, samplesAllowed() ? sampleMarkets : undefined)
  )
)
