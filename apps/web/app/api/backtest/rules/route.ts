import { commit } from "../../../../lib/backtest/server/service"
import { route } from "../../../../server/http"
import { recorded } from "../../../../server/record/account"

import { backtestTools } from "../tools"

/** Saves a rule and calls it final. Only such a rule gets a look at the locked weeks. */
export const POST = route(
  { feature: "backtest", changes: true },
  async ({ viewer, body }) => {
    const tools = await backtestTools(viewer)
    return recorded(tools, "page", "rule_commit", body, () =>
      commit(tools, body)
    )
  }
)
