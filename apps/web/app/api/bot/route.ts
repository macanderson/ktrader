import { askedSide } from "../../bot/side"
import { route } from "../../../server/http"

import { readBot } from "./service"
import { botTools } from "./tools"

/**
 * One of the two bots as it stands: what the owner wants from it and what it
 * last said. `side=real` asks for the one that trades real money. Two reads
 * from file storage.
 */
export const GET = route(
  { feature: "practice_bot" },
  async ({ viewer, query }) => readBot(await botTools(askedSide(query), viewer))
)
