import { readBotStatus } from "@ktrader/db"

import { route } from "../../../server/http"
import { readCoins } from "../../coins/load"
import { sampleCoins } from "../../coins/samples"
import { samplesAllowed } from "../../journal/sources"
import { botTools } from "../bot/tools"

/** The contracts of the bar at the top. A browser test gets made-up ones and asks nobody. */
export const GET = route({ feature: "practice_bot" }, async ({ viewer }) => {
  if (samplesAllowed()) return { ok: true, value: sampleCoins(Date.now()) }
  const read = await Promise.all(
    (["paper", "real"] as const).map(async (side) => {
      const tools = await botTools(side, viewer)
      const status = await readBotStatus(tools.store, tools.viewer).catch(
        () => null
      )
      return status?.turns ?? []
    })
  )
  return { ok: true, value: await readCoins(Date.now(), read.flat()) }
})
