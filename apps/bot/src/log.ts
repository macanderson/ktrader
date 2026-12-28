/** Log lines for whoever runs the bot: one plain sentence each. Never a key. */
import type { LiveEvent } from "@ktrader/core"

export type Level = "info" | "warn" | "error"
export type Log = (level: Level, message: string) => void

/** Writes "2026-12-28T15:00:00.000Z warn The connection to Kalshi was lost." to standard output. */
export const consoleLog =
  (now: () => number): Log =>
  (level, message) => {
    process.stdout.write(
      `${new Date(now()).toISOString()} ${level} ${message}\n`
    )
  }

/** What went wrong, as one sentence. */
export const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** The same words, ending like a sentence. */
export const sentence = (text: string): string =>
  /[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`

/** Says when live prices from Kalshi begin, when they are gone and why, each time once. */
export function priceNews(log: Log): (event: LiveEvent) => void {
  let told = ""
  return (event) => {
    if (event.type !== "health") return
    const kalshi = event.feeds.find(({ id }) => id === "kalshi")
    if (!kalshi) return
    const isLive = kalshi.state === "live"
    const news = isLive ? "Prices arrive live from Kalshi." : kalshi.note
    // Without a reason it is only still connecting.
    if (news === null || news === told) return
    told = news
    log(isLive ? "info" : "warn", news)
  }
}
