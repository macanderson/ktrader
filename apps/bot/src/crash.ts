/**
 * An error that nobody caught ends the process with one line in the log, like
 * any other. `main.ts` imports this file first, so that it is there before
 * anything else can fail, also while the rest is still being loaded.
 */
import { writeSync } from "node:fs"

import { jsonLog, reasonOf, sentence } from "./log"

/** An error can hold the one that caused it, and so on. Deeper than this nobody reads. */
const DEEPEST = 4

/**
 * Where it went wrong and why: the calls that led there, the code and the errors
 * behind it. Only these, because a library may keep whole requests in its errors.
 */
function traceOf(error: unknown, depth = 0): string {
  if (!(error instanceof Error)) return String(error)
  const lines = [error.stack ?? `${error.name}: ${error.message}`]
  if ("code" in error) lines.push(`Code: ${String(error.code)}`)
  if (depth < DEEPEST) {
    if (error.cause !== undefined)
      lines.push(`Caused by: ${traceOf(error.cause, depth + 1)}`)
    if (error instanceof AggregateError)
      for (const one of error.errors.slice(0, DEEPEST))
        lines.push(`One of several: ${traceOf(one, depth + 1)}`)
  }
  return lines.join("\n")
}

/** Written at once: the process ends right after it, and a pipe could still hold the line. */
const log = jsonLog(
  () => Date.now(),
  () => null,
  (line) => {
    try {
      writeSync(1, line)
    } catch {
      // A full pipe takes nothing more. The other output of the process may.
      writeSync(2, line)
    }
  }
)

process.on("uncaughtException", (error) => {
  try {
    log("error", `The bot crashed: ${sentence(reasonOf(error))}`, {
      event: "crashed",
      detail: traceOf(error),
    })
  } finally {
    process.exit(1)
  }
})
