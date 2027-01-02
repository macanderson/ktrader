/** Log lines for whoever runs the scanner: one plain sentence each. Never a key. */
export type Log = (level: "info" | "warn" | "error", message: string) => void

export const consoleLog =
  (now: () => number): Log =>
  (level, message) => {
    process.stdout.write(
      `${new Date(now()).toISOString()} ${level} ${message}\n`
    )
  }

export const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)
