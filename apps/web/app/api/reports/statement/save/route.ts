import { randomUUID } from "node:crypto"

import { route } from "../../../../../server/http"
import { keepStatement } from "../../../../../server/statements"
import { storageOf } from "../../../../../server/storage"
import { askedStatement, statusOfNone } from "../../../../reports/api"
import { readStatement } from "../../../../reports/load"
import { statementToolsOfPerson } from "../../../../reports/for-person"

export const maxDuration = 60

/** Puts the statement into the library of whoever asks. The choices are those of `/api/reports/statement`. Agents have `statement_save`. */
export const POST = route(
  { feature: "practice_bot", changes: true },
  async ({ viewer, query }) => {
    const ask = askedStatement(query)
    if ("problem" in ask)
      return {
        ok: false,
        status: 400,
        refusal: { reason: "bad_request", error: ask.problem },
      }
    const storage = storageOf(viewer)
    const tools = await statementToolsOfPerson(storage)
    const answer = await readStatement(tools, ask)
    if (answer.state !== "ready")
      return {
        ok: false,
        status: statusOfNone(answer.state),
        refusal: { reason: answer.state, error: answer.problem },
      }
    return {
      ok: true,
      value: await keepStatement(answer, storage, {
        now: tools.now(),
        id: randomUUID(),
      }),
    }
  }
)
