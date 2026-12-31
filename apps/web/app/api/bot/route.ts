import { route } from "../../../server/http"

import { readBot } from "./service"
import { onAskedBot } from "./tools"

/**
 * One bot as it stands: what the owner wants from it and what it last said.
 * `bot` names it by its id on the list. A few reads from file storage.
 */
export const GET = route({ feature: "practice_bot" }, ({ viewer, query }) =>
  onAskedBot(query, viewer, readBot)
)
