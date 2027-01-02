import { refuse, route } from "../../../../../server/http"
import { storageOf } from "../../../../../server/storage"
import { askedStatement, statusOfNone } from "../../../../reports/api"
import { readStatement } from "../../../../reports/load"
import { fileName, statementPdf } from "../../../../reports/pdf"
import { statementToolsOfPerson } from "../../../../reports/for-person"

export const maxDuration = 60

/**
 * The same statement as `/api/reports/statement`, with the same choices, as a PDF to keep.
 * Its name says the days: "ktrader-statement-2026-12-01-to-2026-12-31.pdf".
 */
export const GET = route(
  { feature: "practice_bot" },
  async ({ viewer, query }) => {
    const ask = askedStatement(query)
    if ("problem" in ask)
      return refuse(400, { reason: "bad_request", error: ask.problem })
    const tools = await statementToolsOfPerson(storageOf(viewer))
    const answer = await readStatement(tools, ask)
    if (answer.state !== "ready")
      return refuse(statusOfNone(answer.state), {
        reason: answer.state,
        error: answer.problem,
      })
    const bytes = await statementPdf(answer, tools.now())
    return new Response(Buffer.from(bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${fileName(answer)}.pdf"`,
        "Cache-Control": "no-store",
      },
    })
  }
)
