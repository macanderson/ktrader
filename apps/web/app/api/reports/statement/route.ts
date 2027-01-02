import { route } from "../../../../server/http"
import { storageOf } from "../../../../server/storage"
import { askedStatement } from "../../../reports/api"
import { readStatement } from "../../../reports/load"
import { statementToolsOfPerson } from "../../../reports/for-person"

export const maxDuration = 60

/**
 * The statement of the account at Kalshi of whoever asks from the day `from` to the day `to`, both
 * of New York like "2026-12-30". Without `from` it begins with the account, without `to`
 * it ends today. `manual=1` counts the trades placed by hand, and `balances=1` shows
 * deposits, withdrawals and balances: without them it is profit alone.
 */
export const GET = route(
  { feature: "practice_bot" },
  async ({ viewer, query }) => {
    const ask = askedStatement(query)
    if ("problem" in ask)
      return {
        ok: false,
        status: 400,
        refusal: { reason: "bad_request", error: ask.problem },
      }
    return {
      ok: true,
      value: await readStatement(
        await statementToolsOfPerson(storageOf(viewer)),
        ask
      ),
    }
  }
)
