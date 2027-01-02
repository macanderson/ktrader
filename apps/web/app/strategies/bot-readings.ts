/**
 * What every bot of the list says, for `readEverything` in `load.ts`: the strategy pages, Home, the
 * markets and the proposals take it from there. Only file storage is asked.
 */
import {
  countsForSide,
  inUse,
  isOldBot,
  type ListedBot,
  OLD_BOTS,
} from "@ktrader/core/bots/list"
import { can, readBotList } from "@ktrader/db"

import { logError } from "../../server/log"
import type { BotTools } from "../api/bot/service"
import { readOne } from "../api/bots/list"
import type { BotReading } from "../bot/api"

const LIST_DOWN =
  "The list of your bots cannot be read right now, so all but the first two are here without their names and without what they do now. Load the page again in a minute."

/**
 * Whether whoever asks gets what this bot did by itself. An agent gets no paper bot beside the
 * main one: one of them can be in a blind test, where a trade, a profit or the time of an order
 * is a look at the test. `bot_ledger` has one that the agent names.
 */
export const isShownTo = (
  caller: BotTools["caller"],
  bot: Pick<ListedBot, "id" | "side">
): boolean => caller === "person" || countsForSide(bot)

export interface ListRead {
  /** Every bot that may be shown, in the order of the list, also those that were put away. */
  listed: ListedBot[]
  /** What those in use say, by their id, without the two from before the list. */
  readings: Map<string, BotReading>
  /** In words. Null when the list could be read. */
  problem: string | null
}

export async function readListed(tools: BotTools): Promise<ListRead> {
  const { store, viewer, caller } = tools
  const list = await readBotList(store, viewer).catch((error: unknown) => {
    logError("reading the list of bots", error)
    return null
  })
  const listed = (list?.bots ?? OLD_BOTS).filter((bot) =>
    isShownTo(caller, bot)
  )
  const others = can(viewer, "practice_bot")
    ? inUse(listed).filter(({ id }) => !isOldBot(id))
    : []
  return {
    listed,
    readings: new Map(
      await Promise.all(
        others.map(async (bot) => [bot.id, await readOne(tools, bot)] as const)
      )
    ),
    problem: list === null ? LIST_DOWN : null,
  }
}
