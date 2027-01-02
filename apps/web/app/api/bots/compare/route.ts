import { route } from "../../../../server/http"
import { sharedLimiter } from "../../../../server/limits"
import { systemDocuments } from "../../../../server/storage"
import { botTools } from "../../bot/tools"
import { readComparedBots } from "./compare"

/** What every bot made is counted from its fills. */
export const maxDuration = 60

const often = sharedLimiter({
  name: "bots-compare",
  most: 30,
  withinMs: 60_000,
  now: () => Date.now(),
  store: systemDocuments,
})

/** Every bot in use beside the others, as `ComparedBots`: `app/bots/compare.ts`. */
export const GET = route(
  { feature: "practice_bot", limit: { by: often } },
  async ({ viewer }) => readComparedBots(await botTools("paper", viewer))
)
