/**
 * An error that nobody caught ends the process with one line in the log, like
 * any other. `main.ts` imports this file first, so that it is there before
 * anything else can fail, also while the rest is still being loaded.
 */
import { writeSync } from "node:fs"

import { jsonLog, reasonOf, sentence } from "./log"

/** Written at once: the process ends right after it, and a pipe could still hold the line. */
const log = jsonLog(
  () => Date.now(),
  () => null,
  (line) => {
    writeSync(1, line)
  }
)

process.on("uncaughtException", (error) => {
  try {
    log("error", `The bot crashed: ${sentence(reasonOf(error))}`, {
      event: "crashed",
    })
  } finally {
    process.exit(1)
  }
})
