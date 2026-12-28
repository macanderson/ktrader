import { route } from "../../../server/http"

import { readBot } from "./service"
import { botTools } from "./tools"

/** The bot as it stands: what the owner wants from it and what it last said. Two reads from file storage. */
export const GET = route({ feature: "practice_bot" }, async ({ viewer }) =>
  readBot(await botTools(viewer))
)
