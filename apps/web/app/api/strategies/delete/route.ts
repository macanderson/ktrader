import { deleteRule } from "@ktrader/db"
import { isId, shape } from "@ktrader/db/check"

import { route } from "../../../../server/http"
import { botTools } from "../../bot/tools"

/**
 * Deletes a rule that its owner saved. Its backtests stay counted, and a bot that
 * trades it goes on: it has a copy of its own.
 */
export const POST = route(
  {
    feature: "backtest",
    changes: true,
    body: shape<{ id: string }>({ id: isId }),
  },
  async ({ viewer, body }) => {
    const { openDb } = await botTools("paper", viewer)
    const db = await openDb()
    if (!db)
      return {
        ok: false,
        status: 503,
        refusal: {
          reason: "no_database",
          error: "No database is connected, so there are no saved rules.",
        },
      }
    await deleteRule(db, viewer, body.id)
    return { ok: true, value: { deleted: body.id } }
  }
)
