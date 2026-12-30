import { askedSide } from "../../../bot/side"
import { route } from "../../../../server/http"

import { readHistory } from "../service"
import { botTools } from "../tools"

export const maxDuration = 800

/**
 * Every order with its reason, the newest lines of the signal log, and the
 * commands so far. With `check=1` the chain of the signal log is proven from the
 * newest checkpoint on. With `check=all` every line is read, which takes longer the
 * longer the log is: minutes, once the log has lines of some years.
 */
export const GET = route(
  { feature: "practice_bot" },
  async ({ viewer, query }) =>
    readHistory(await botTools(askedSide(query), viewer), {
      check: query.get("check") === "all" ? "all" : query.get("check") === "1",
      run: query.get("run"),
      before: query.get("before"),
    })
)
