import { route } from "../../../../server/http"

import { askedPeriod, readPeriodReport } from "../period"
import { askedContracts } from "../service"
import { onAskedBot } from "../tools"

export const maxDuration = 60

/**
 * What a bot's trades made from the day `from` to the day `to`, both of New York and both in
 * it, like "2026-12-30". Without one there is no end on that side. `class`, `asset` and
 * `kind` choose contracts, as in `/api/bot/history`.
 */
export const GET = route(
  { feature: "practice_bot" },
  async ({ viewer, query }) => {
    const period = askedPeriod(query.get("from"), query.get("to"))
    if (!period.ok) return period
    const choice = askedContracts({
      class: query.getAll("class"),
      asset: query.getAll("asset"),
      kind: query.getAll("kind"),
    })
    if (!choice.ok) return choice
    return onAskedBot(query, viewer, (tools) =>
      readPeriodReport(tools, period.value, choice.value)
    )
  }
)
