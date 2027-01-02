import { route } from "../../../../server/http"
import { recorded } from "../../../../server/record/account"
import { restoreStrategies, strategiesAsked } from "../../../strategies/deleted"
import { botTools } from "../../bot/tools"

/** Puts deleted strategies back into every list. */
export const POST = route(
  { feature: "backtest", changes: true, body: strategiesAsked },
  async ({ viewer, body: { strategies } }) => {
    const tools = await botTools("paper", viewer)
    return recorded(tools, "page", "strategy_restore", { strategies }, () =>
      restoreStrategies(strategies, tools)
    )
  }
)
