/**
 * Log lines for whoever runs the bot: one JSON object on each line, with one plain
 * sentence in it. Never a key: every message goes through `redact`.
 *
 * {"ts":"2026-12-28T15:00:00.000Z","level":"warn","event":"prices","botId":"owner","runId":null,"message":"..."}
 */
import type { LiveEvent } from "@ktrader/core"
import { errorWords } from "@ktrader/db/error-words"

import { CLOCK_GAP_MS } from "./clock"
import type { OrderMoments } from "./order-times"
import { redact } from "./redact"

export type Level = "info" | "warn" | "error"

/** What a line is about. A filter or an alarm may look for these, so a code never changes its meaning. */
export type LogEvent =
  | "bot_started"
  | "bot_not_started"
  | "bot_told_to_stop"
  | "lease_taken"
  | "lease_waiting"
  | "lease_abandoned"
  | "clock_set_back"
  | "lease_lost"
  | "lease_released"
  | "shift_ending"
  | "venue_ready"
  | "venue_failed"
  | "mode_changed"
  | "account_opened"
  | "paper_verdict"
  | "run_started"
  | "run_ended"
  | "run_code_changed"
  | "run_paused"
  | "run_goes_on"
  | "stop_unconfirmed"
  | "cancel_unconfirmed"
  | "switch_off_failed"
  | "order_cleared"
  | "order_not_sent"
  | "exchange_reread"
  | "exchange_changed"
  | "cash_moved"
  | "cash_not_moved"
  | "kalshi_account_changed"
  | "position_taken"
  | "hand_trade"
  | "result_without_value"
  | "order_news"
  | "order_times"
  | "rule_turn"
  | "look_failed"
  | "look_slow"
  | "order_lost_to_saves"
  | "thread_paused"
  | "messages_late"
  | "signal_log_checked"
  | "signal_log_failed"
  | "signal_log_restarted"
  | "positions_unchecked"
  | "positions_checked"
  | "history_failed"
  | "history_saved"
  | "history_incomplete"
  | "prices"
  | "clock"
  | "inputs_failed"
  | "inputs_read"
  | "self_learning"
  | "packages"
  | "settings"
  | "shared_strategies"
  | "books_copied"
  | "books_not_copied"
  | "books_recovered"
  | "journal_disk_failed"
  | "journal_disk_back"
  | "place_failed"
  | "thread_ended"
  | "ages_stopped"
  | "unhandled"
  | "crashed"

export interface LogAbout {
  event: LogEvent
  /** Null when the line is not about a run. */
  runId?: string | null
  /** For `order_times`: the moments of one order, in epoch milliseconds. */
  times?: OrderMoments
  /** More for whoever looks for the cause, such as where in the code it went wrong. Only in the log. */
  detail?: string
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
  (level, message, { event, runId = null, detail, times }) => {
    const ts = new Date(now()).toISOString()
    const line = {
      ts,
      level,
      event,
      botId: botId(),
      runId,
      message: redact(message),
      ...(detail !== undefined && { detail: redact(detail) }),
      ...(times && { times }),
    }
    write(`${JSON.stringify(line)}\n`)
  }

/** The same failure in a row is said this often. */
const SAME_FAILURE_MS = 60_000

/** A look comes many times a second. What fails in each of them is said once a minute. */
export function calmly(log: Log, now: () => number): Log {
  let last = { message: "", ts: -Infinity }
  return (level, message, about) => {
    if (about.event === "look_failed") {
      const ts = now()
      if (message === last.message && ts - last.ts < SAME_FAILURE_MS) return
      last = { message, ts }
    }
    log(level, message, about)
  }
}

/** What went wrong, as one sentence without a key or a row of the database in it. An error without words gives its name. */
export const reasonOf = (error: unknown): string =>
  redact(
    error instanceof Error ? errorWords(error) || error.name : String(error)
  )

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

/**
 * Says when this computer's clock and Kalshi's clearly differ, and when they agree again,
 * each time once. The gap has to shrink to half of `CLOCK_GAP_MS` before they do.
 *
 * @param gapMs `KalshiClock.gapMs`. The hubs run on the corrected clock, so they see no gap.
 */
export function clockNews(
  log: Log,
  gapMs: () => number
): (event: LiveEvent) => void {
  /** Which way the clock was wrong when we last said so. */
  let told: "ahead of" | "behind" | null = null
  return (event) => {
    if (event.type !== "health") return
    const gap = gapMs()
    const size = Math.abs(gap)
    if (size >= CLOCK_GAP_MS) {
      const way = gap > 0 ? "behind" : "ahead of"
      if (way === told) return
      told = way
      // Rounded down, because it is the least that the clocks differ.
      const seconds = (Math.floor(size / 100) / 10).toFixed(1)
      log(
        "warn",
        `This computer's clock is at least ${seconds} seconds ${way} Kalshi's. The bot goes by Kalshi's time, so nothing has to be done.`,
        { event: "clock" }
      )
    } else if (told !== null && size <= CLOCK_GAP_MS / 2) {
      told = null
      log("info", "This computer's clock and Kalshi's agree again.", {
        event: "clock",
      })
    }
  }
}
