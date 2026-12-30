/**
 * The bot's process. It joins the live stream, runs the engine and hands both
 * to two traders: one with paper money and one with real money. Each trades what
 * its owner set on the Bot page.
 *
 * This file only names the real clients. What the process does with them is in
 * `start.ts`, where a test can run it.
 */
import "./crash"

import { getDb, openDocuments } from "@ktrader/db"
import { systemClock } from "@ktrader/live/clock"
import { createMinuteHistories } from "@ktrader/live/history"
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
    readMinutes: createMinuteHistories(rest),
    clock: systemClock,
    signals: process,
  })
)
