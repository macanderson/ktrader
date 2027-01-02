import { startRun } from "../../../../lib/backtest/server/service"
import { route } from "../../../../server/http"

import { backtestTools } from "../tools"

/** Counts a run and answers with what it may load. The lock is decided here. */
export const POST = route(
  { feature: "backtest", changes: true },
  async ({ viewer, body }) => startRun(await backtestTools(viewer), body)
)
