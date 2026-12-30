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
import { askIndexList } from "@ktrader/kalshi/index-list"
import { systemClock } from "@ktrader/live/clock"
import { createMinuteHistories } from "@ktrader/live/history"
import { quickRest } from "@ktrader/live/jobs/kalshi"
import { openHub } from "@ktrader/live/open-hub"

import { timePassed } from "./clock"
import { selfLearningStarter } from "./self-learning-process"
import { runBot } from "./start"

const rest = quickRest()

process.exit(
  await runBot(process.env, {
    openDocuments,
    getDb,
    openHub,
    askIndexList,
    rest,
    readMinutes: createMinuteHistories(rest),
    clock: systemClock,
    passed: timePassed(),
    signals: process,
    startSelfLearning: selfLearningStarter(process.env),
  })
)
