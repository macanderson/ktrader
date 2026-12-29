import { route } from "../../../../server/http"

import { readActivity } from "../service"
import { botTools } from "../tools"

/** The newest lines of the bot's live log. One read from file storage. */
export const GET = route({ feature: "practice_bot" }, async ({ viewer }) =>
  readActivity(await botTools(viewer))
)
