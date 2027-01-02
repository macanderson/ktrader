/**
 * An error that nobody caught ends the process with one line in the log, like
 * any other. `process.ts` imports this file first, so that it is there before
 * anything else can fail, also while the rest is still being loaded.
 */
import { writeSync } from "node:fs"

import { errorWords } from "@ktrader/db/error-words"

import { jsonLog, reasonOf, sentence } from "./log"

/** An error can hold the one that caused it, and so on. Deeper than this nobody reads. */
const DEEPEST = 4

/** An error can be anything, also something that fails when it is read. */
function wordsOf(read: () => string): string {
  try {
    return read()
  } catch {
    return "Something that cannot be read"
  }
}

/**
 * Where it went wrong and why: the calls that led there, the code and the errors
 * behind it. Only these, because a library may keep whole requests in its errors.
 */
function traceOf(error: unknown, depth = 0): string {
  if (!(error instanceof Error)) return wordsOf(() => String(error))
  const own = error.stack ?? `${error.name}: ${error.message}`
  // The stack begins with the message, and that of a query has the rows in it.
  const lines = [own.replace(error.message, () => errorWords(error))]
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

/** Writes all of it before it returns. A pipe that is nearly full takes a part at a time. */
function writeAll(output: number, line: string): void {
  let rest = Buffer.from(line)
  while (rest.length > 0) rest = rest.subarray(writeSync(output, rest))
}

/** Written at once: the process ends right after it, and a pipe could still hold the line. */
const log = jsonLog(
  () => Date.now(),
  () => null,
  (line) => {
    try {
      writeAll(1, line)
    } catch {
      // A full pipe takes nothing more. The other output of the process may.
      writeAll(2, line)
    }
  }
)

process.on("uncaughtException", (error) => {
  try {
    const reason = wordsOf(() => reasonOf(error))
    log("error", `The bot crashed: ${sentence(reason)}`, {
      event: "crashed",
      detail: wordsOf(() => traceOf(error)),
    })
  } finally {
    process.exit(1)
  }
})
