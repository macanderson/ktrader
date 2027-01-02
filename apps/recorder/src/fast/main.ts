/**
 * The process of the fast feeds. `fast/process.ts` starts it beside the recorder of Kalshi, without
 * Kalshi's key. It is the first to be ended when memory is short.
 */
import { writeFileSync } from "node:fs"
import { setPriority } from "node:os"
import { join } from "node:path"

import { systemClock } from "@ktrader/live/clock"

import { systemClockSource } from "../clock/system"
import { freeBytes } from "../disk"
import { SECOND } from "../format"
import { consoleLog, reasonOf, sentence } from "../log"
import { openStore } from "../open-store"
import { FastRecorder, LIMITS } from "./recorder"
import { fastStore } from "./store"

const MB = 1024 * 1024
/**
 * Gives way to the recorder of Kalshi, but not to everything. At the lowest priority on a busy
 * machine messages waited for minutes, and their time of arrival was wrong by as much.
 */
const PRIORITY = 5
/** Buffers of a socket are not in the heap that `--max-old-space-size` limits. */
const MOST_MEMORY = 400 * MB

const log = consoleLog(Date.now)

function giveWay(): void {
  try {
    setPriority(PRIORITY)
    writeFileSync("/proc/self/oom_score_adj", "1000")
  } catch (error) {
    log(
      "warn",
      `The fast feeds run without a lower priority: ${sentence(reasonOf(error))}`
    )
  }
}

async function main(): Promise<void> {
  giveWay()
  const { env } = process
  // The recorder read the same settings before it started this process, and refused wrong ones.
  const primary = openStore(env.RECORDER_PRIMARY, "RECORDER_PRIMARY", env)
  const second = openStore(
    env.RECORDER_SECOND_COPY,
    "RECORDER_SECOND_COPY",
    env
  )
  if (!primary) throw new Error("RECORDER_PRIMARY names no store.")
  const recorder = await FastRecorder.start({
    dir: join(
      env.RECORDER_DATA_DIR?.trim() || "/var/lib/ktrader-recorder",
      "fast"
    ),
    primary: fastStore(primary),
    second: second && fastStore(second),
    copyFrom: env.RECORDER_COPY_FROM?.trim() || null,
    minFreeBytes:
      (Number(env.RECORDER_MIN_FREE_MB) || 1_024) * MB + LIMITS.folderBytes,
    freeBytes,
    clock: systemClock,
    clockSource: systemClockSource(Date.now),
    random: Math.random,
    log,
  })
  const end = (code: number): void => {
    void recorder.stop().finally(() => process.exit(code))
  }
  setInterval(() => {
    if (process.memoryUsage.rss() > MOST_MEMORY) {
      log("error", "The fast feeds use too much memory. They start again.")
      process.exit(1)
    }
    if (recorder.isStopped) process.exit(1)
    if (process.connected) process.send?.(recorder.status())
  }, 5 * SECOND)
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      end(0)
    })
  // The recorder that started this process is gone.
  process.on("disconnect", () => {
    end(0)
  })
}

const fail = (error: unknown): void => {
  log("error", `The fast feeds failed: ${sentence(reasonOf(error))}`)
  process.exit(1)
}
process.on("uncaughtException", fail)
process.on("unhandledRejection", fail)
main().catch(fail)
