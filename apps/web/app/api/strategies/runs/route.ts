import { route } from "../../../../server/http"
import { botTools } from "../../bot/tools"
import { readVersionRuns } from "../../bots/runs"

/** It reads every run there ever was that this strategy took part in. */
export const maxDuration = 60

/** Every run of a strategy, whichever bot it was, against its tests. `ref` names it as in `app/strategies/names.ts`. */
export const GET = route(
  { feature: "practice_bot" },
  async ({ viewer, query }) =>
    readVersionRuns(await botTools("paper", viewer), query.get("ref") ?? "")
)
