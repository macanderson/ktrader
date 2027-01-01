import { commit } from "../../../../lib/backtest/server/service"
import { route } from "../../../../server/http"

import { backtestTools } from "../tools"

/** Saves a rule and calls it final. Only such a rule gets a look at the locked weeks. */
export const POST = route(
  { feature: "backtest", changes: true },
  async ({ viewer, body }) => commit(await backtestTools(viewer), body)
)
