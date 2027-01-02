/** The bots of somebody who is about to be switched off: which of them trade, and stopping them. */
import { inUse } from "@ktrader/core/bots/list"
import {
  type BotOwner,
  type DocumentStore,
  ownerOfBot,
  readBotControl,
  readBotList,
  stopBot,
  type Viewer,
} from "@ktrader/db"

import { noteCommands } from "@ktrader/db/bot-list"

import { recordCommand, recordOutcome } from "../../app/api/bot/audit"
import type { CommandEntry } from "../../app/bot/api"
import { logError } from "../log"

export interface TradingBot {
  owner: BotOwner
  name: string
}

/** Every bot of this tenant whose switch is on. Null when that cannot be read. */
export async function tradingBotsOf(
  store: DocumentStore,
  tenant: Viewer
): Promise<TradingBot[] | null> {
  try {
    const list = await readBotList(store, tenant)
    if (!list) return null
    const bots = await Promise.all(
      inUse(list.bots).map(async (bot) => {
        const owner = ownerOfBot(tenant, bot)
        const { control, problem } = await readBotControl(store, owner)
        return {
          bot: { owner, name: bot.name ?? SIDES[bot.side] },
          // One without commands has never been started.
          isOn: control.enabled,
          isUnknown: problem === "damaged" || problem === "unreachable",
        }
      })
    )
    if (bots.some(({ isUnknown }) => isUnknown)) return null
    return bots.filter(({ isOn }) => isOn).map(({ bot }) => bot)
  } catch (error) {
    logError("reading which bots of a user trade", error)
    return null
  }
}
const SIDES = {
  real: "the bot with real money",
  paper: "the bot on paper",
} as const

/**
 * Stops each of them as its owner would, and says so in its list of commands. Answers with the names
 * of those that could not be reached.
 */
export async function stopAll(
  store: DocumentStore,
  bots: readonly TradingBot[],
  { now, newId, by }: { now: number; newId(): string; by: string }
): Promise<string[]> {
  const failed: string[] = []
  for (const { owner, name } of bots)
    try {
      const entry: CommandEntry = {
        id: newId(),
        ts: now,
        userId: owner.userId,
        by: "page",
        caller: { kind: "person", userId: by },
        command: { kind: "stop" },
        outcome: null,
      }
      // A stop is never held up by a list that cannot be written.
      const written = await recordCommand(store, owner, entry).catch(() => null)
      await stopBot(store, owner, now)
      const { control } = await readBotControl(store, owner)
      if (control.enabled) throw new Error("The bot is still switched on.")
      await noteCommands(store, owner, control.revision)
      if (written?.state === "saved")
        await recordOutcome(store, owner, entry, {
          kind: "done",
          ts: now,
          revision: control.revision,
        })
    } catch (error) {
      logError("stopping a bot of a user who was switched off", error)
      failed.push(name)
    }
  return failed
}
