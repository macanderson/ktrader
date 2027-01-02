import { refuse, route } from "../../../../../server/http"
import { storageOf } from "../../../../../server/storage"
import { askedStatement, statusOfNone } from "../../../../reports/api"
import { cashCsv, tradesCsv } from "../../../../reports/csv"
import { readStatement } from "../../../../reports/load"
import { fileName } from "../../../../reports/pdf"
import { statementToolsOfPerson } from "../../../../reports/for-person"

export const maxDuration = 60

/**
 * One list of the same statement as `/api/reports/statement`, with the same choices, for a
 * spreadsheet: `list=trades`, or `list=cash`, which needs `balances=1`.
 */
export const GET = route(
  { feature: "practice_bot" },
  async ({ viewer, query }) => {
    const ask = askedStatement(query)
    if ("problem" in ask)
      return refuse(400, { reason: "bad_request", error: ask.problem })
    const list = query.get("list") === "cash" ? "cash" : "trades"
    const answer = await readStatement(
      await statementToolsOfPerson(storageOf(viewer)),
      ask
    )
    if (answer.state !== "ready")
      return refuse(statusOfNone(answer.state), {
        reason: answer.state,
        error: answer.problem,
      })
    const text = list === "cash" ? cashCsv(answer) : tradesCsv(answer)
    if (text === null)
      return refuse(400, {
        reason: "no_balances",
        error:
          "The cash is only in a statement of a whole account with balances. Switch them on, and choose no single bot.",
      })
    return new Response(text, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName(answer)}-${list}.csv"`,
        "Cache-Control": "no-store",
      },
    })
  }
)
