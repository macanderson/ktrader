/**
 * The bot's live log, `bot/<owner>/activity.json`: its newest lines, for the Bot
 * page. Nothing is decided from it and nothing is proven with it. What has to
 * last is in the signal log (`bot-signals.ts`) and in the database.
 *
 * Only the bot writes it. Two processes can, for a moment, while one hands over
 * to the next, so it is saved with compare and swap and lines are merged.
 */
import type { ActivityKind, ActivityLine } from "@ktrader/core"

import type { DocumentStore } from "./blob"
import { isId, isMoment, isText, listOf, oneOf, orNull, shape } from "./check"
import { type JsonDocument, jsonDocument } from "./documents"
import { type BotOwner, botFolder } from "./bot-owner"

/** Lines that are kept: about eight hours of a bot that looks once a minute. */
export const MOST_ACTIVITY = 500

export interface SavedActivity {
  /** Oldest first. */
  lines: ActivityLine[]
}

const isLine = shape<ActivityLine>({
  id: isId,
  ts: isMoment,
  level: oneOf<ActivityLine["level"]>({ info: true, warn: true, error: true }),
  kind: oneOf<ActivityKind>({ minute: true, order: true, bot: true }),
  ticker: orNull(isId),
  text: isText,
})
const isActivity = shape<SavedActivity>({ lines: listOf(isLine) })

export const activityOf = (owner: BotOwner): JsonDocument<SavedActivity> =>
  jsonDocument(`${botFolder(owner)}activity.json`, (saved) =>
    isActivity(saved) ? saved : null
  )

/** Both lists as one, oldest first, no line twice, and no more than are kept. */
export function mergeActivity(
  kept: readonly ActivityLine[],
  fresh: readonly ActivityLine[]
): ActivityLine[] {
  const known = new Set(kept.map(({ id }) => id))
  return [...kept, ...fresh.filter(({ id }) => !known.has(id))]
    .sort((a, b) => a.ts - b.ts)
    .slice(-MOST_ACTIVITY)
}

export type ActivityReading =
  | { state: "ready"; lines: ActivityLine[] }
  /** The bot has never written one. */
  | { state: "missing" }
  | { state: "damaged" }

/** Rejects when the store does not answer. */
export async function readBotActivity(
  store: DocumentStore,
  owner: BotOwner
): Promise<ActivityReading> {
  const { value, etag } = await activityOf(owner).load(store)
  if (value) return { state: "ready", lines: value.lines }
  return { state: etag === null ? "missing" : "damaged" }
}
