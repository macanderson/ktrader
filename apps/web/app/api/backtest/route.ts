import { readSetup } from "../../../lib/backtest/server/service"
import { route } from "../../../server/http"

import { backtestTools } from "./tools"

/** What there is to test on, the saved rules and the runs so far. */
export const GET = route({ feature: "backtest" }, async ({ viewer }) => ({
  ok: true,
  value: await readSetup(await backtestTools(viewer)),
}))
