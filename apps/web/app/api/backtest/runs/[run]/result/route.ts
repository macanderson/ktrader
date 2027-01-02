import { finishRun } from "../../../../../../lib/backtest/server/service"
import { route } from "../../../../../../server/http"

import { backtestTools } from "../../../tools"

/** Writes down how a run ended. The first report stands. */
export const POST = route(
  { feature: "backtest", changes: true },
  async ({ viewer, params, body }) =>
    finishRun(await backtestTools(viewer), params.run ?? "", body)
)
