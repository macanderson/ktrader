import type { PeriodAnswer } from "../../../bot/api"
import { route } from "../../../../server/http"

import { askedPeriod, readPeriodReport } from "../period"
import { type Answer, askedContracts, yes } from "../service"
import { onAskedBot } from "../tools"

export const maxDuration = 60

/**
 * What a bot's trades made from the day `from` to the day `to`, both of New York and both in
 * it, like "2026-12-30". Without one there is no end on that side. `class`, `asset` and
 * `kind` choose contracts, as in `/api/bot/history`.
 */
export const GET = route(
  { feature: "practice_bot" },
  async ({ viewer, query }): Promise<Answer<PeriodAnswer>> => {
    const period = askedPeriod(query.get("from"), query.get("to"))
    if (!period.ok) return period
    const choice = askedContracts({
      class: query.getAll("class"),
      asset: query.getAll("asset"),
      kind: query.getAll("kind"),
    })
    if (!choice.ok) return choice
    return onAskedBot<PeriodAnswer>(query, viewer, async (tools) => {
      const read = await readPeriodReport(tools, period.value, choice.value)
      if (read.ok) return yes({ state: "ready", ...read.value })
      const { reason } = read.refusal
      return reason === "no_database" || reason === "unreachable"
        ? yes({ state: reason })
        : read
    })
  }
)
