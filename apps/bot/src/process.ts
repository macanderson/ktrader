/**
 * The bot's process. It joins the live stream, runs the engine and hands both to the bots
 * of the list. Each trades what its owner set for it.
 *
 * Every thread begins here: the first one, which starts the others, and one for each bot
 * with real money. This file only names the real clients and the real threads. What they
 * do is in `threads.ts` and `start.ts`, where a test can run it.
 */
import "./crash"

import { getDb, openDocuments } from "@ktrader/db"
import { askIndexList } from "@ktrader/kalshi/index-list"
import { systemClock } from "@ktrader/live/clock"
import { createMinuteHistories } from "@ktrader/live/history"
import { quickRest } from "@ktrader/live/jobs/kalshi"
import { openHub } from "@ktrader/live/open-hub"

import { timePassed } from "./clock"
import { jsonLog } from "./log"
import {
  keepMemoryProcess,
  keepPackageProcess,
  memoryStarter,
  packageStarter,
  packageWire,
} from "./package-process"
import { PACKAGE_WIRE } from "./package-odds"
import { selfLearningStarter } from "./self-learning-process"
import { runBot } from "./start"
import type { BotClients } from "./start"
import { yieldToReal } from "./thread-priority"
import { placeOf, runThreads } from "./threads"
import { channelWire, linesWritten, taskOfThread, workersOf } from "./workers"

const rest = quickRest()
const clients: BotClients = {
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
  packageWire: () => packageWire(PACKAGE_WIRE),
  underlyingCharts: rest,
}
const wire = channelWire("ktrader-bot")
const task = taskOfThread()
if (task) yieldToReal(task.thread)
else {
  const log = jsonLog(
    () => systemClock.now(),
    () => null
  )
  // One for both: whatever is said on it costs this thread a copy for each.
  const packages = packageWire(PACKAGE_WIRE)
  keepPackageProcess(
    packages,
    packageStarter(process.env),
    () => performance.now(),
    log
  )
  keepMemoryProcess(
    packages,
    memoryStarter(process.env),
    (ms, run) => systemClock.after(ms, run),
    log
  )
}
const code = task
  ? await runBot(process.env, clients, placeOf(task, wire))
  : await runThreads(process.env, clients, wire, workersOf(import.meta.url))
await linesWritten()
process.exit(code)
