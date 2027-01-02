/**
 * Whose bot, and which one. Every document of a bot is in the folder that `botFolder` names.
 *
 * The two bots from before there was a list have no `botId`: the paper bot, which a plain
 * viewer means, and the one with real money. The list of all of them is in `bot-list.ts`.
 */
import type { BotSide } from "@ktrader/core"
import type { ListedBot } from "@ktrader/core/bots/list"

import { tenantFolder } from "./tenant-documents"
import type { Viewer } from "./viewer"

export interface BotOwner extends Viewer {
  /** Whether it trades real money. Left out for paper. */
  readonly side?: BotSide
  /** A bot that was made for the list. Left out for the two from before. */
  readonly botId?: string
}

/** The two old bots keep the folders that they always had, so that a bot from before the list still finds its documents. */
export const botFolder = (owner: BotOwner): string => {
  const { side, botId } = owner
  const folder = tenantFolder("bot", owner)
  if (botId !== undefined) return `${folder}bots/${botId}/`
  return side === "real" ? `${folder}real/` : folder
}

/** The owner's bot on the list, for everything that takes a `BotOwner`. `viewer` may be the owner of another bot. */
export const ownerOfBot = (
  { userId, role, accountId }: Viewer,
  { id, side }: Pick<ListedBot, "id" | "side">
): BotOwner => ({
  userId,
  role,
  ...(accountId !== undefined && { accountId }),
  ...(side === "real" && { side }),
  ...(id !== "paper" && id !== "real" && { botId: id }),
})

/** The id on the list. */
export const botIdOf = ({
  side,
  botId,
}: Pick<BotOwner, "side" | "botId">): string => botId ?? side ?? "paper"
