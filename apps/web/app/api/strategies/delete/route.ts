import { route } from "../../../../server/http"
import { recorded } from "../../../../server/record/account"
import { deleteStrategies, strategiesAsked } from "../../../strategies/deleted"
import { botTools } from "../../bot/tools"

/**
 * Deletes strategies: they go from every list to pick from. A bot that trades one goes on,
 * and all but the owner's saved rules can be put back (`restore`).
 */
export const POST = route(
  { feature: "backtest", changes: true, body: strategiesAsked },
  async ({ viewer, body: { strategies } }) => {
    const tools = await botTools("paper", viewer)
    return recorded(tools, "page", "strategy_delete", { strategies }, () =>
      deleteStrategies(strategies, tools)
    )
  }
)
