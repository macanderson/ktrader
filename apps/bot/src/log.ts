/**
 * Log lines for whoever runs the bot: one JSON object on each line, with one plain
 * sentence in it. Never a key.
 *
 * {"ts":"2026-12-28T15:00:00.000Z","level":"warn","event":"prices","botId":"owner","runId":null,"message":"..."}
 */
import type { LiveEvent } from "@ktrader/core"

export type Level = "info" | "warn" | "error"

/** What a line is about. A filter or an alarm may look for these, so a code never changes its meaning. */
export type LogEvent =
  | "bot_started"
  | "bot_not_started"
  | "bot_told_to_stop"
  | "lease_taken"
  | "lease_waiting"
  | "lease_lost"
  | "lease_released"
  | "shift_ending"
  | "venue_ready"
  | "venue_failed"
  | "mode_changed"
  | "account_opened"
  | "run_started"
  | "run_ended"
  | "run_code_changed"
  | "stop_unconfirmed"
  | "cancel_unconfirmed"
  | "switch_off_failed"
  | "order_cleared"
  | "order_news"
  | "rule_turn"
  | "look_failed"
  | "look_slow"
  | "signal_log_failed"
  | "signal_log_restarted"
  | "positions_unchecked"
  | "positions_checked"
  | "history_failed"
  | "history_saved"
  | "history_incomplete"
  | "prices"
  | "inputs_failed"
  | "inputs_read"
  | "settings"
  | "unhandled"

export interface LogAbout {
  event: LogEvent
  /** Null when the line is not about a run. */
  runId?: string | null
}

export type Log = (level: Level, message: string, about: LogAbout) => void

const toStandardOutput = (line: string): void => {
  process.stdout.write(line)
}

/** Writes each line as JSON. `botId` is asked at every line: at the start it is not known yet. */
export const jsonLog =
  (
    now: () => number,
    botId: () => string | null,
    write: (line: string) => void = toStandardOutput
  ): Log =>
  (level, message, { event, runId = null }) => {
    const ts = new Date(now()).toISOString()
    const line = { ts, level, event, botId: botId(), runId, message }
    write(`${JSON.stringify(line)}\n`)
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
    log(isLive ? "info" : "warn", news, { event: "prices" })
  }
}
