/** Log lines for whoever runs the recorder: one plain sentence each. Never a key, never a price. */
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
