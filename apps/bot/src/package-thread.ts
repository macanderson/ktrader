/**
 * Starts the thread with the packages (`package-odds-main.ts`) when the first question is
 * asked, and looks after it: one that ended is started again, and one that gives no answer
 * for a minute is ended. Only the first thread of the process does this, for all of them.
 */
import { BroadcastChannel, Worker } from "node:worker_threads"

import type { Env } from "./config"
import type { Log } from "./log"
import type { PackageNews, PackageWire } from "./package-odds"
import { redact } from "./redact"

/** The name of the channel that all threads of the process open. */
export const PACKAGE_WIRE = "ktrader-package-odds"
/** The channel for what a model cannot hear: see `package-memory.ts`. No thread that trades opens it. */
export const MEMORY_WIRE = "ktrader-package-memory"
/**
 * What the heap of that thread may take. A package that needs more ends that thread alone.
 * `apps/bot/deploy/aws/memory.test.mjs` checks that the container has room for it.
 */
const HEAP_MB = 256
/** So long a model may work without giving an answer. One that works longer has to do it in parts. */
export const HANGS_MS = 60_000
/** At least so long between two starts, so that one that always fails at once does not keep a processor busy. */
export const START_AGAIN_MS = 60_000

/** A channel that every thread of this process can open by its name. It keeps no thread alive unless that thread lives for it. */
export function packageWire<News = PackageNews>(
  name: string,
  { keepsAlive = false } = {}
): PackageWire<News> {
  const channel = new BroadcastChannel(name)
  if (!keepsAlive) channel.unref()
  return {
    post: (news) => {
      channel.postMessage(news)
    },
    onNews: (listener) => {
      channel.onmessage = (event) => {
        listener((event as { data: News }).data)
      }
    },
  }
}

export interface PackageThread {
  /** Resolves with how it ended, in words. Never rejects. */
  ended: Promise<string>
  end(): void
}

const isBundled = import.meta.url.endsWith(".mjs")
const MAIN = new URL(
  isBundled ? "package-odds-main.mjs" : "package-odds-main.ts",
  import.meta.url
)

/** @param env The bot's own settings. Of these the thread gets the names of the packages, and no key. */
export const packageStarter =
  (env: Env, main = MAIN) =>
  (): PackageThread => {
    const { CONTRACT_PACKAGES } = env
    const worker = new Worker(main, {
      name: "package-odds",
      env: { CONTRACT_PACKAGES, NODE_ENV: env.NODE_ENV },
      resourceLimits: { maxOldGenerationSizeMb: HEAP_MB },
      // As in `workersOf`: the bundle and the packages are plain JavaScript.
      ...(isBundled && { execArgv: [] }),
    })
    // It never ends by itself. Left alone it would keep a process going that wants to end.
    worker.unref()
    let why = ""
    return {
      ended: new Promise((resolve) => {
        worker.on("error", (error) => {
          why = ` ${redact(String(error))}`
        })
        worker.on("exit", (code) => {
          resolve(`It ended with code ${code}.${why}`)
        })
      }),
      end: () => void worker.terminate(),
    }
  }

/**
 * Starts the thread when somebody asks and looks after it.
 *
 * @param passed Milliseconds that only go forward: nobody sets this clock.
 */
export function keepPackageThread(
  wire: PackageWire,
  start: () => PackageThread,
  passed: () => number,
  log: Log
): void {
  let running: PackageThread | null = null
  let startedAt = -Infinity
  /** Since when a question waits for an answer. */
  let waitingSince: number | null = null
  const begin = (): void => {
    const thread = start()
    running = thread
    startedAt = passed()
    waitingSince = null
    log("info", "The packages of contract types are being loaded.", {
      event: "packages",
    })
    void thread.ended.then((how) => {
      running = null
      log(
        "error",
        `The thread with the packages of contract types is gone, so a strategy that goes by their odds buys nothing. ${how} It is started again within a minute.`,
        { event: "packages" }
      )
    })
  }
  wire.onNews(({ kind }) => {
    const now = passed()
    if (kind === "answer") {
      waitingSince = null
      return
    }
    if (kind !== "ask") return
    if (running === null) {
      if (now - startedAt >= START_AGAIN_MS) begin()
      return
    }
    waitingSince ??= now
    if (now - waitingSince < HANGS_MS) return
    waitingSince = now
    log(
      "error",
      `A package of contract types gave no answer for ${HANGS_MS / 1_000} seconds. Its thread is ended.`,
      { event: "packages" }
    )
    running.end()
  })
}
