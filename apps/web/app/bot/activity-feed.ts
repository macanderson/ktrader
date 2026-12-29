/** What the bot's live log shows and how often it is asked for. */
import type { ActivityLine } from "@ktrader/core"

/** The bot saves new lines about every 15 seconds. */
export const FEED_EVERY_MS = 10_000

export type Shown = "all" | "minute" | "order" | "trouble"

/** The lines that a filter lets through. */
export const linesFor = (
  lines: readonly ActivityLine[],
  shown: Shown
): ActivityLine[] =>
  lines.filter(({ kind, level }) => {
    if (shown === "all") return true
    return shown === "trouble" ? level !== "info" : kind === shown
  })
