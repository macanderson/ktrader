import { route } from "../../../../server/http"
import { onAskedBot } from "../../bot/tools"
import { readRunLedger } from "../runs"

/** A long run has thousands of fills and as many lines of the signal log. */
export const maxDuration = 60

/** The profit and loss of one run of a bot, trade by trade: `run`, or without it the newest. */
export const GET = route({ feature: "practice_bot" }, ({ viewer, query }) =>
  onAskedBot(query, viewer, (tools) => readRunLedger(tools, query.get("run")))
)
