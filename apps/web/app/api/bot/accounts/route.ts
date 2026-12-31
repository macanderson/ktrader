import { route } from "../../../../server/http"

import { readAccounts } from "../service"
import { botTools } from "../tools"

/**
 * What the account with real money and the one on paper are worth, for the bar
 * at the top of every page. Only reads file storage, and never the database.
 */
export const GET = route({ feature: "practice_bot" }, async ({ viewer }) =>
  readAccounts(await botTools("real", viewer), await botTools("paper", viewer))
)
