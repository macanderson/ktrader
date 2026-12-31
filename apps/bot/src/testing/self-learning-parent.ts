/**
 * A bot in a process of its own, for tests that kill it or take something away from it. It
 * starts what `self-learning-stand-in.ts` does, and writes how that ended.
 */
import { openSync } from "node:fs"
import { devNull } from "node:os"
import { fileURLToPath } from "node:url"

import type { SelfLearningOrder } from "@ktrader/live/jobs/self-learning"

import { selfLearningStarter } from "../self-learning-process"

const [, , order = "", wish] = process.argv
const standIn = fileURLToPath(
  new URL("self-learning-stand-in.ts", import.meta.url)
)

/** Until the system gives this process no more. */
function openAllFiles(): void {
  try {
    for (;;) openSync(devNull, "r")
  } catch {
    // That was the last one.
  }
}

if (wish === "no free file") openAllFiles()
const { ended } = selfLearningStarter(
  process.env,
  standIn
)(JSON.parse(order) as SelfLearningOrder)
process.stdout.write(JSON.stringify(await ended))
