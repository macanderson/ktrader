/**
 * The recorder's process. It only reads: it holds a read-only key and has no
 * code path that places an order. Settings and secrets come from the
 * environment: see README.md.
 */
import { createBudget } from "@ktrader/kalshi/budget"
import { LIVE_HOSTS } from "@ktrader/kalshi/hosts"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { authHeaders } from "@ktrader/kalshi/sign"
import { systemClock } from "@ktrader/live/clock"

import { systemClockSource } from "./clock/system"
import { ConfigError, readConfig } from "./config"
import { freeBytes } from "./disk"
import { FastProcess, forkFast } from "./fast/process"
import { LockError } from "./lock"
import { consoleLog, reasonOf, sentence } from "./log"
import { Recorder } from "./recorder"

const log = consoleLog(Date.now)

async function main(): Promise<number> {
  const config = readConfig(process.env)
  // Before the server moves to this version it asks whether it starts with its settings.
  if (process.argv.includes("--check")) {
    log("info", "This version accepts the settings. Nothing was recorded.")
    return 0
  }
  const { credentials } = config
  const rest = new KalshiRest({
    // Reading only. This client is never given the right to write.
    hosts: LIVE_HOSTS,
    sign: (method, path, now) => authHeaders(credentials, method, path, now),
    budget: createBudget({ capacity: 300, perSecond: config.restPerSecond }),
  })
  let fast: FastProcess | null = null
  const recorder = await Recorder.start({
    config,
    socketUrl: LIVE_HOSTS.socket,
    rest,
    clock: systemClock,
    clockSource: systemClockSource(Date.now),
    random: Math.random,
    log,
    freeBytes,
    fast: () =>
      fast?.report() ?? {
        spot: {},
        notes: [],
        fast: { running: false, starts: 0, status: null },
      },
  })
  // Only once Kalshi is being recorded.
  fast = new FastProcess({
    start: () => forkFast(process.env),
    clock: systemClock,
    log,
  })

  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      void recorder.stop(`it was told to with ${signal}`)
    })
  // Nothing may end the process half way through a file.
  process.on("uncaughtException", (error) => {
    log(
      "error",
      `Something failed that nobody handled: ${sentence(reasonOf(error))}`
    )
    void recorder.stop("of an error nobody handled")
  })
  process.on("unhandledRejection", (error) => {
    log(
      "error",
      `Something failed that nobody handled: ${sentence(reasonOf(error))}`
    )
  })

  const reason = await recorder.stopped
  await fast.stop()
  // Told to stop is a clean end. Anything else lets the service manager start it again.
  return reason.startsWith("it was told to") ? 0 : 1
}

main().then(
  (code) => {
    process.exit(code)
  },
  (error: unknown) => {
    if (error instanceof ConfigError || error instanceof LockError)
      log("error", error.message)
    else
      log("error", `The recorder could not start: ${sentence(reasonOf(error))}`)
    // 78 is "configuration error" to systemd, which then does not start it again and again.
    process.exit(error instanceof ConfigError ? 78 : 1)
  }
)
