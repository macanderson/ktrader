/**
 * Starts the process with the packages (`package-odds-main.ts`) when the first question is
 * asked, and looks after it: one that ended is started again, and one that gives no answer
 * for a minute is ended. In the same way the process that makes and keeps what their models
 * remember (`package-memory-main.ts`), when a model first wants its memory. How they run is
 * in `package-bridge.ts`. Only the first thread of the bot's process does this, for all.
 */
import { fileURLToPath } from "node:url"
import { BroadcastChannel } from "node:worker_threads"

import type { Env } from "./config"
import type { Log } from "./log"
import { startPackageProcess } from "./package-bridge"
import type { BridgeOptions, PackageProcess } from "./package-bridge"
import type { WantsMemory } from "./package-memory"
import { MEMORY_WIRE } from "./package-odds"
import type { PackageNews, PackageWire } from "./package-odds"

/** So long a model may work without giving an answer. One that works longer has to do it in parts. */
export const HANGS_MS = 60_000
/** At least so long between two starts, so that one that always fails at once does not keep a processor busy. */
export const START_AGAIN_MS = 60_000
/** The pause between two starts doubles with every failure in a row, up to this. */
export const LONGEST_PAUSE_MS = 15 * 60_000
/** One that has run this long did not fail in a row with the one before. */
export const STEADY_MS = 10 * 60_000
/** The same reason is said again after this long. */
const SAY_AGAIN_MS = 60 * 60_000

/** A channel that every thread of this process can open by its name. It keeps no thread alive unless that thread lives for it. */
export function packageWire<News = PackageNews>(
  name: string,
  { keepsAlive = false } = {}
): PackageWire<News> {
  const channel = new BroadcastChannel(name)
  if (!keepsAlive) channel.unref()
  const listeners: ((news: News) => void)[] = []
  return {
    post: (news) => {
      channel.postMessage(news)
    },
    onNews: (listener) => {
      listeners.push(listener)
      channel.onmessage = (event) => {
        const { data } = event as { data: News }
        for (const hear of listeners) hear(data)
      }
    },
  }
}

const isBundled = import.meta.url.endsWith(".mjs")
const mainOf = (name: string): string =>
  fileURLToPath(new URL(`${name}.${isBundled ? "mjs" : "ts"}`, import.meta.url))

/** What a process needs to start. */
const TO_RUN = ["NODE_ENV", "PATH", "TMPDIR"]
/** What the process with the packages gets of the bot's settings: their names, and no key. */
const FOR_ODDS = ["CONTRACT_PACKAGES", ...TO_RUN]
/** What the one that keeps memories gets: where the documents are, too. */
const FOR_MEMORIES = [
  ...FOR_ODDS,
  "BLOB_READ_WRITE_TOKEN",
  "DOCUMENTS_BUCKET",
  "AWS_REGION",
]

/** @param env The bot's own settings. */
export const packageStarter =
  (env: Env, main = mainOf("package-odds-main"), options?: BridgeOptions) =>
  (): PackageProcess =>
    startPackageProcess("odds", main, only(env, FOR_ODDS), [], options)

export const memoryStarter =
  (env: Env, main = mainOf("package-memory-main"), options?: BridgeOptions) =>
  (wanted: readonly WantsMemory[]): PackageProcess =>
    startPackageProcess(
      "memory",
      main,
      only(env, FOR_MEMORIES),
      wanted.map((news) => [MEMORY_WIRE, news] as const),
      options
    )

/** These settings, as far as they are set. */
const only = (env: Env, names: readonly string[]): Env =>
  Object.fromEntries(
    names.flatMap((name) =>
      env[name] === undefined ? [] : [[name, env[name]]]
    )
  )

/** How long to wait before the next start, and whether a reason is to be said. */
function failures(passed: () => number) {
  let inARow = 0
  const said = new Map<string, number>()
  return {
    /** Call when one that started at `startedAt` has ended. */
    ended(startedAt: number): number {
      inARow = passed() - startedAt >= STEADY_MS ? 1 : inARow + 1
      return Math.min(START_AGAIN_MS * 2 ** (inARow - 1), LONGEST_PAUSE_MS)
    },
    isNews(how: string): boolean {
      const now = passed()
      if (now - (said.get(how) ?? -Infinity) < SAY_AGAIN_MS) return false
      // A crash can word itself anew every time.
      if (said.size >= 100) said.clear()
      said.set(how, now)
      return true
    },
    isFirst: () => inARow === 0,
  }
}

/**
 * Starts the process when somebody asks and looks after it.
 *
 * @param passed Milliseconds that only go forward: nobody sets this clock.
 */
export function keepPackageProcess(
  wire: PackageWire,
  start: () => PackageProcess,
  passed: () => number,
  log: Log
): void {
  let running: PackageProcess | null = null
  let startedAt = -Infinity
  let pause = START_AGAIN_MS
  /** Since when a question waits for an answer. */
  let waitingSince: number | null = null
  let isHung = false
  const failed = failures(passed)
  const begin = (): void => {
    const one = start()
    running = one
    startedAt = passed()
    waitingSince = null
    isHung = false
    if (failed.isFirst())
      log("info", "The packages of contract types are being loaded.", {
        event: "packages",
      })
    void one.ended.then((ending) => {
      running = null
      pause = failed.ended(startedAt)
      const how = isHung
        ? `A package of contract types gave no answer for ${HANGS_MS / 1_000} seconds.`
        : ending
      if (failed.isNews(how))
        log(
          "error",
          `The process with the packages of contract types is gone, so a strategy that goes by their odds buys nothing. ${how} It is started again, after a pause that grows while it fails.`,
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
      if (now - startedAt >= pause) begin()
      return
    }
    waitingSince ??= now
    if (now - waitingSince < HANGS_MS) return
    waitingSince = now
    isHung = true
    running.end()
  })
}

/**
 * Starts the process that keeps the memories when a model first wants one, and again after
 * it ended: a memory has to be made every day, also when nobody asks for it again. A `make`
 * that never comes back ends it (`MAKE_MS`).
 */
export function keepMemoryProcess(
  wire: PackageWire,
  start: (wanted: readonly WantsMemory[]) => PackageProcess,
  after: (ms: number, run: () => void) => unknown,
  log: Log,
  passed: () => number = () => performance.now()
): void {
  /** What was ever wanted. A process that is started again hears nothing of it any more. */
  const wanted = new Map<string, WantsMemory>()
  const failed = failures(passed)
  let isThere = false
  const begin = (): void => {
    if (failed.isFirst())
      log(
        "info",
        "What the packages of contract types remember is being read.",
        {
          event: "packages",
        }
      )
    const startedAt = passed()
    void start([...wanted.values()]).ended.then((how) => {
      const pause = failed.ended(startedAt)
      if (failed.isNews(how))
        log(
          "error",
          `The process that keeps what the packages of contract types remember is gone. ${how} It is started again, after a pause that grows while it fails. Until then no model gets newer numbers.`,
          { event: "packages" }
        )
      after(pause, begin)
    })
  }
  wire.onNews((news) => {
    if (news.kind !== "wants") return
    wanted.set(news.contractTypeId, news)
    if (isThere) return
    isThere = true
    begin()
  })
}
