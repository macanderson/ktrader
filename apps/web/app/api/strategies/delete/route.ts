import { route } from "../../../../server/http"
import { deleteStrategies, strategiesAsked } from "../../../strategies/deleted"
import { botTools } from "../../bot/tools"

/**
 * Deletes strategies: they go from every list to pick from. A bot that trades one goes on,
 * and all but the owner's saved rules can be put back (`restore`).
 */
export const POST = route(
  { feature: "backtest", changes: true, body: strategiesAsked },
  async ({ viewer, body }) =>
    deleteStrategies(body.strategies, await botTools("paper", viewer))
)
