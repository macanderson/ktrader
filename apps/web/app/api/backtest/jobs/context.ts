import type { Viewer } from "@ktrader/db"

import type { Context } from "../../../../server/capabilities/handler"
import { openTools } from "../../../../server/capabilities/tools"
import { backtestTools } from "../tools"

/**
 * What `backtest_run` works with, for the person at the page: `openTools` opens it for an
 * agent, who does not get the sealed days that a test in the browser reads.
 */
export const jobContext = async (viewer: Viewer): Promise<Context> => ({
  viewer,
  tools: { ...openTools(viewer), backtest: await backtestTools(viewer) },
})
