/** The program of a member's paper bot, with the real clients: `MEMBER_ACCOUNT=… MEMBER_USER=… pnpm --filter bot member`. */
import "./crash"

import { getDb, openDocuments } from "@ktrader/db"
import { askIndexList } from "@ktrader/kalshi/index-list"
import { systemClock } from "@ktrader/live/clock"
import { createMinuteHistories } from "@ktrader/live/history"
import { quickRest } from "@ktrader/live/jobs/kalshi"
import { openHub } from "@ktrader/live/open-hub"

import { timePassed } from "./clock"
import { runMemberBot } from "./member-process"
import { linesWritten } from "./workers"

const rest = quickRest()
const code = await runMemberBot(process.env, {
  openDocuments,
  getDb,
  openHub,
  askIndexList,
  rest,
  readMinutes: createMinuteHistories(rest),
  clock: systemClock,
  passed: timePassed(),
  signals: process,
})
await linesWritten()
process.exit(code)
