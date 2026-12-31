import { route } from "../../../../server/http"
import { restoreStrategies, strategiesAsked } from "../../../strategies/deleted"
import { botTools } from "../../bot/tools"

/** Puts deleted strategies back into every list. */
export const POST = route(
  { feature: "backtest", changes: true, body: strategiesAsked },
  async ({ viewer, body }) =>
    restoreStrategies(body.strategies, await botTools("paper", viewer))
)
