import { askedSide } from "../../../../bot/side"
import { isObject, route } from "../../../../../server/http"

import { deleteRun } from "../../service"
import { botTools } from "../../tools"

/** Deletes a whole run on paper, `{runId}`. A run on an exchange is refused. */
export const POST = route(
  { feature: "practice_bot", changes: true, body: isObject },
  async ({ viewer, query, body }) =>
    deleteRun(await botTools(askedSide(query), viewer), body)
)
