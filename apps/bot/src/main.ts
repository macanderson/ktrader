/**
 * The bot's process. It joins the live stream, runs the engine and hands both
 * to the trader. It trades on paper unless its own environment allows the demo
 * exchange. Real money is not connected: see `venues.ts`.
 *
 * This file only names the real clients. What the process does with them is in
 * `start.ts`, where a test can run it.
 */
import { getDb, openDocuments } from "@ktrader/db"
import { systemClock } from "@ktrader/live/clock"
import { createMinuteHistory } from "@ktrader/live/history"
import { quickRest } from "@ktrader/live/jobs/kalshi"
import { openHub } from "@ktrader/live/open-hub"

import { runBot } from "./start"

const rest = quickRest()

process.exit(
  await runBot(process.env, {
    openDocuments,
    getDb,
    openHub,
    rest,
    readMinutes: createMinuteHistory(rest),
    clock: systemClock,
    signals: process,
  })
)
