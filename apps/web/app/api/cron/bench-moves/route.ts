import { getDb, getViewer } from "@ktrader/db"

import { runBenchMoves } from "../../../../server/bench-moves-job"
import { botTools } from "../../bot/tools"
import { cronJob } from "../cron"

/** It reads what `/lab/bench` reads, and adds rows to one table. */
export const maxDuration = 300

/** Every hour: writes down which legs of the owner's bench stand elsewhere than before. */
export const GET = cronJob("bench-moves", maxDuration, (tools) =>
  runBenchMoves({
    ...tools,
    openDb: getDb,
    bots: async () => {
      const viewer = await getViewer()
      return {
        paper: await botTools("paper", viewer),
        real: await botTools("real", viewer),
      }
    },
  })
)
