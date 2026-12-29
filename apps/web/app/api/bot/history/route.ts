import { askedSide } from "../../../bot/side"
import { route } from "../../../../server/http"

import { readHistory } from "../service"
import { botTools } from "../tools"

/**
 * Every order with its reason, the newest lines of the signal log, and the
 * commands so far. With `check=1` the whole signal log is read and its chain
 * is proven, which takes longer the longer the log is.
 */
export const GET = route(
  { feature: "practice_bot" },
  async ({ viewer, query }) =>
    readHistory(await botTools(askedSide(query), viewer), {
      check: query.get("check") === "1",
      run: query.get("run"),
      before: query.get("before"),
    })
)
