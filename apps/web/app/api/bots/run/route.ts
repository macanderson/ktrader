import { route } from "../../../../server/http"
import { askedContracts } from "../../bot/service"
import { onAskedBot } from "../../bot/tools"
import { readRunLedger } from "../runs"

/** A long run has thousands of fills and as many lines of the signal log. */
export const maxDuration = 60

/**
 * The profit and loss of one run of a bot, trade by trade: `run`, or without it the newest.
 * `class`, `asset` and `kind` choose contracts, as in `/api/bot/history`.
 */
export const GET = route(
  { feature: "practice_bot" },
  async ({ viewer, query }) => {
    const choice = askedContracts({
      class: query.getAll("class"),
      asset: query.getAll("asset"),
      kind: query.getAll("kind"),
    })
    if (!choice.ok) return choice
    return onAskedBot(query, viewer, (tools) =>
      readRunLedger(tools, query.get("run"), choice.value)
    )
  }
)
