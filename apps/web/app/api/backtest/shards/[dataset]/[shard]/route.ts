import { readDay } from "../../../../../../lib/backtest/server/service"
import { route } from "../../../../../../server/http"

import { backtestTools } from "../../../tools"

/** A day never changes, so a browser may keep an open one for good. It is still nobody else's. */
const KEEP = "private, max-age=31536000, immutable"

/** One day of markets, packed. A locked day only goes to the locked run that is under way. */
export const GET = route(
  { feature: "backtest" },
  async ({ viewer, params, query }) => {
    const day = await readDay(
      await backtestTools(viewer),
      params.dataset ?? "",
      params.shard ?? "",
      query.get("run")
    )
    if (!day.ok) return day
    const { body, locked } = day.value
    return new Response(new Uint8Array(body), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(body.length),
        "Cache-Control": locked ? "no-store" : KEEP,
      },
    })
  }
)
