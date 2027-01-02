/**
 * All bots side by side, each by its newest run, as the list of bots shows them. The numbers are
 * those of `@ktrader/core/records/bot-compare`. Only reads.
 *
 * A run that was deleted is in none of it: its fills are gone with it, `listNewestRuns` no longer names
 * it, and of the status and the signal log only what is about the run that is compared is taken.
 */
import type { BotStatus, BotStatusDetails } from "@ktrader/core"
import { inUse, type ListedBot, OLD_BOTS } from "@ktrader/core/bots/list"
import { botOfRun } from "@ktrader/core/bots/run-id"
import { worthByResult } from "@ktrader/core/capture/growth"
import { activityOf } from "@ktrader/core/records/activity"
import {
  compareRuns,
  inTableOrder,
  type WorthBefore,
} from "@ktrader/core/records/bot-compare"
import { type LedgerTrade, runLedger } from "@ktrader/core/records/run-ledger"
import {
  type BotRun,
  can,
  type Db,
  listNewestRuns,
  listRunFills,
  notedPayouts,
  ownerOfBot,
  readBotList,
  readBotStatus,
  readRunSignals,
} from "@ktrader/db"

import { logError } from "../../../../server/log"
import type { ComparedBot, ComparedBots } from "../../../bots/compare"
import { isShownTo } from "../../../strategies/bot-readings"
import type { Answer, BotTools } from "../../bot/service"
import { DATABASE_DOWN, NO_DATABASE, NOT_ALLOWED } from "../runs"

const LIST_DOWN =
  "The list of your bots cannot be read right now, so only the first two are here. The margins are for all of them."

type Said = (BotStatus & BotStatusDetails) | null

/**
 * What the account was worth before the trades of the run. A paper account gets no money during a run, so its
 * worth at the start says it all, and the status has that. The share of a bot with real money changes
 * with every payment and every other bot, so for those the signal log is read. For all paper bots that
 * would be thousands of files.
 */
async function worthOf(
  { store, viewer }: BotTools,
  bot: ListedBot,
  run: BotRun,
  status: Said,
  trades: readonly LedgerTrade[]
): Promise<WorthBefore> {
  if (status === null) return null
  if (bot.side === "paper")
    return status.runId === run.id &&
      status.worth !== undefined &&
      status.pnlRun !== undefined
      ? { kind: "start", worth: status.worth - status.pnlRun }
      : null
  try {
    const signals = await readRunSignals(
      store,
      ownerOfBot(viewer, bot),
      run,
      status.signals.seq
    )
    return {
      kind: "log",
      worth: worthByResult([{ trades, signals, legName: (leg) => leg ?? "" }]),
    }
  } catch (error) {
    logError("reading what an account was worth", error)
    return null
  }
}

/**
 * @param named A bot that an agent names, also one that was put away. Without it an agent gets none beside the main one (`isShownTo`).
 * They count for the margins all the same. A person gets every bot.
 */
export async function readComparedBots(
  tools: BotTools,
  named?: string
): Promise<Answer<ComparedBots>> {
  if (!can(tools.viewer, "practice_bot")) return NOT_ALLOWED
  try {
    const db = await tools.openDb()
    const value = db ? await compareIn(tools, db, named) : nothing(NO_DATABASE)
    return { ok: true, value: { now: tools.now(), ...value } }
  } catch (error) {
    logError("comparing the bots", error)
    return { ok: true, value: { now: tools.now(), ...nothing(DATABASE_DOWN) } }
  }
}

const nothing = (problem: string): Omit<ComparedBots, "now"> => ({
  ...{ tries: 0, bots: [], leftOut: 0, problem },
})

async function compareIn(
  tools: BotTools,
  db: Db,
  named: string | undefined
): Promise<Omit<ComparedBots, "now">> {
  const { store, viewer, caller, now } = tools
  const [list, runs, noted] = await Promise.all([
    readBotList(store, viewer).catch((error: unknown) => {
      logError("reading the list of bots", error)
      return null
    }),
    listNewestRuns(db, viewer),
    // Without the payouts that wait outside the database, a few trades stay open for longer.
    notedPayouts(store).catch((error: unknown) => {
      logError("reading what markets paid", error)
      return undefined
    }),
  ])
  const fills = await listRunFills(db, viewer, runs, noted)
  const all = list?.bots ?? OLD_BOTS
  const shown = all.filter(
    (bot) =>
      bot.id === named || (bot.archivedTs === null && isShownTo(caller, bot))
  )
  const time = now()
  const read = await Promise.all(
    runs.map(async (run) => {
      const trades = runLedger({
        ...{ runId: run.id, fills: fills.of(run.id), plans: fills.plans },
        ...{ results: fills.results, signals: [] },
      })
      const bot = shown.find(({ id }) => id === botOfRun(run))
      const status: Said = bot
        ? await readBotStatus(store, ownerOfBot(viewer, bot)).catch(
            (error: unknown) => {
              logError("reading the status of a bot", error)
              return null
            }
          )
        : null
      const until = run.endedTs ?? status?.heartbeatTs ?? time
      return {
        bot: botOfRun(run),
        ...{ run, trades },
        lastedMs: Math.max(0, until - run.startedTs),
        worth: bot ? await worthOf(tools, bot, run, status, trades) : null,
        tally: status?.runId === run.id ? (status.counts?.run ?? null) : null,
      }
    })
  )
  const { tries, runs: compared } = compareRuns(read)
  const rows = shown.map((bot): ComparedBot => {
    const one = read.find((run) => run.bot === bot.id)
    const result = compared.find((run) => run.bot === bot.id)
    return one && result
      ? {
          ...{ bot, standing: result.standing, result },
          startedTs: one.run.startedTs,
          did: activityOf(one.tally, one.trades),
        }
      : { bot, standing: "no_trades", result: null }
  })
  return {
    ...{ tries, bots: inTableOrder(rows) },
    leftOut: inUse(all).filter((bot) => !shown.includes(bot)).length,
    problem: list === null ? LIST_DOWN : null,
  }
}
