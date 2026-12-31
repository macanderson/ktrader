import { route } from "../../../server/http"

import { readBot } from "./service"
import { onAskedBot } from "./tools"

/**
 * One bot as it stands: what the owner wants from it and what it last said.
 * `bot` names it by its id on the list. A few reads from file storage, and one of the
 * database for a bot that has ended paper runs: the owner can have deleted one.
 */
export const GET = route({ feature: "practice_bot" }, ({ viewer, query }) =>
  onAskedBot(query, viewer, readBot)
)
