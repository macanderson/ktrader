/** The list of the owner's bots: how each one is, and what its newest run made. Only reads. */
import { knowsList, type Micros } from "@ktrader/core"
import {
  type BotList,
  isOldBot,
  type ListedBot,
  OLD_BOTS,
} from "@ktrader/core/bots/list"
import { accountValue } from "@ktrader/core/money"
import {
  predictionsBalance,
  sharedCapital,
} from "@ktrader/core/predictions-balance"
import {
  can,
  listNewestRuns,
  ownerOfBot,
  readBotControl,
  readBotList,
  readBotStatus,
} from "@ktrader/db"

import { logError } from "../../../server/log"
import type { BotReading } from "../../bot/api"
import { readingOf } from "../../bot/reading"
import { OLD_FOR_LIST, strategyNow } from "../../bot/words"
import type { BotLine, BotsView, RunLine, VersionBot } from "../../bots/api"
import { versionBots } from "../../bots/each-version"
import { botWord } from "../../bots/words"
import { readDeletedStrategies } from "../../strategies/deleted"
import { type Answer, type BotTools, seriesHeld } from "../bot/service"
import { DATABASE_DOWN, NO_DATABASE, NOT_ALLOWED, runLines } from "./runs"

const LIST_DOWN =
  "The list of your bots cannot be read right now, so only the first two are here."

/** The newest run of each bot, by its id on the list. */
async function newestRuns(
  tools: BotTools
): Promise<{ runs: Map<string, RunLine>; problem: string | null }> {
  try {
    const db = await tools.openDb()
    if (!db) return { runs: new Map(), problem: NO_DATABASE }
    const lines = await runLines(
      tools,
      db,
      await listNewestRuns(db, tools.viewer)
    )
    return {
      runs: new Map([...lines.values()].map((line) => [line.bot, line])),
      problem: null,
    }
  } catch (error) {
    logError("reading the newest run of each bot", error)
    return { runs: new Map(), problem: DATABASE_DOWN }
  }
}

/** The commands and the status of one bot. The versions on the server are about all of them, and left out. */
async function readOne(tools: BotTools, bot: ListedBot): Promise<BotReading> {
  const { store, sample, commit } = tools
  const owner = ownerOfBot(tools.viewer, bot)
  const [{ control, problem, lost }, status] = await Promise.all([
    readBotControl(store, owner, (error) =>
      logError("reading the commands of a bot", error)
    ),
    readBotStatus(store, owner).catch((error: unknown) => {
      logError("reading the status of a bot", error)
      return "unreachable" as const
    }),
  ])
  return readingOf({
    ...{ side: bot.side, bot: bot.id, sample, commit, now: tools.now() },
    name: isOldBot(bot.id) ? null : bot.name,
    storage: store.kind,
    control,
    controlProblem: problem,
    lost,
    status: status === "unreachable" ? null : status,
    statusUnreachable: status === "unreachable",
  })
}

function lineOf(
  bot: ListedBot,
  reading: BotReading,
  run: RunLine | null
): BotLine {
  const { status, control, permission, now } = reading
  return {
    bot,
    state: botWord(reading, now),
    isOn: permission.ok,
    strategy: control.plan === null ? null : strategyNow(reading).name,
    account:
      status === null
        ? null
        : reading.side === "paper" || sharedCapital(status)
          ? (status.worth ?? accountValue(status.cash, status.positions))
          : predictionsBalance(status),
    run,
  }
}

/**
 * The predictions balance of every account that the bots trade in, added up. The bots in one account
 * all report the same capital, so of each account the newest report counts alone. A bot
 * that names no account comes from before they could be picked: they were all in one.
 * Null when one of them is not known: a sum without it would be too small.
 */
function capitalOf(statuses: readonly BotReading["status"][]): Micros | null {
  const newest = new Map<number, { ts: number; all: Micros | null }>()
  for (const status of statuses) {
    if (!status?.capital) continue
    const account = status.accounts?.used ?? 0
    const { heartbeatTs: ts, capital, cashElsewhere = 0 } = status
    const isKnown = predictionsBalance(status) !== null
    if (ts > (newest.get(account)?.ts ?? -Infinity))
      newest.set(account, {
        ts,
        all: isKnown ? capital.all + cashElsewhere : null,
      })
  }
  return newest.size === 0
    ? null
    : [...newest.values()].reduce<Micros | null>(
        (sum, { all }) => (sum === null || all === null ? null : sum + all),
        0
      )
}

/** `BotsView.toMake`, while a bot can be made. */
async function readToMake(
  { store, viewer }: BotTools,
  all: BotList,
  readings: readonly BotReading[],
  status: BotReading["status"]
): Promise<VersionBot[] | null> {
  const paper = readings.filter(({ side }) => side === "paper")
  // Who takes unread commands for none makes a second bot for the same version.
  const isKnown = ({ controlProblem: problem }: BotReading): boolean =>
    problem === null || problem === "missing"
  if (!paper.every(isKnown)) return null
  try {
    const gone = await readDeletedStrategies(store, viewer)
    return versionBots({
      ...{ bots: all, status, gone: gone.map(({ hash }) => hash) },
      plans: new Map(paper.map(({ bot, control }) => [bot, control.plan])),
    })
  } catch (error) {
    logError("reading which strategies were deleted", error)
    return null
  }
}

/** `tools` may be those of any bot: this is about all of them. */
export async function readBots(tools: BotTools): Promise<Answer<BotsView>> {
  const { store, viewer } = tools
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  const [list, { runs, problem }] = await Promise.all([
    readBotList(store, viewer).catch((error: unknown) => {
      logError("reading the list of bots", error)
      return null
    }),
    newestRuns(tools),
  ])
  const all = list?.bots ?? OLD_BOTS
  const bots = await Promise.all(
    all
      .filter(({ archivedTs }) => archivedTs === null)
      .map(async (bot) => ({ bot, reading: await readOne(tools, bot) }))
  )
  const old = bots.find(({ bot }) => bot.id === "paper")?.reading.status ?? null
  const noNewBot =
    list === null ? LIST_DOWN : knowsList(old) ? null : OLD_FOR_LIST
  const readings = bots.map(({ reading }) => reading)
  const line = ({ bot, reading }: (typeof bots)[number]) =>
    lineOf(bot, reading, runs.get(bot.id) ?? null)
  return {
    ok: true,
    value: {
      now: tools.now(),
      bots: [
        ...bots.filter(({ bot }) => bot.side === "real"),
        ...bots.filter(({ bot }) => bot.side === "paper"),
      ].map(line),
      away: all
        .filter(({ archivedTs }) => archivedTs !== null)
        .map((bot) => ({ bot, run: runs.get(bot.id) ?? null })),
      capital: capitalOf(readings.map(({ status }) => status)),
      taken: bots.flatMap(({ bot, reading: { control, status } }) =>
        bot.side === "paper"
          ? []
          : bot.series === null
            ? seriesHeld(control, status)
            : [bot.series]
      ),
      noNewBot,
      toMake:
        noNewBot === null ? await readToMake(tools, all, readings, old) : [],
      problem,
    },
  }
}
