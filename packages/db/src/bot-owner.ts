/**
 * Whose bot, and which of the two: the one that trades paper money or the one that
 * trades real money. Every document of a bot is in the folder that is named here.
 */
import type { BotSide } from "@ktrader/core"

import type { Viewer } from "./viewer"

export interface BotOwner extends Viewer {
  /** Left out for the paper bot, so a plain viewer means that one. */
  readonly side?: BotSide
}

/** The paper bot was there first, so its documents are where they always were. */
export const botFolder = ({ userId, side }: BotOwner): string =>
  side === "real" ? `bot/${userId}/real/` : `bot/${userId}/`
