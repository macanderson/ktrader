/**
 * Starts the thread with the packages (`package-odds-main.ts`) when the first question is
 * asked, and looks after it: one that ended is started again, and one that gives no answer
 * for a minute is ended. In the same way the thread that makes and keeps what their models
 * remember (`package-memory-main.ts`), when a model first wants its memory. Only the first
 * thread of the process does this, for all of them.
 */
import { BroadcastChannel, Worker } from "node:worker_threads"

import type { Env } from "./config"
import type { Log } from "./log"
import type { WantsMemory } from "./package-memory"
import type { PackageNews, PackageWire } from "./package-odds"
import { redact } from "./redact"

/** The name of the channel that all threads of the process open. */
export const PACKAGE_WIRE = "ktrader-package-odds"
/** The channel for what a model cannot hear: see `package-memory.ts`. No thread that trades opens it. */
export const MEMORY_WIRE = "ktrader-package-memory"
/**
 * What the heap of that thread may take. It is no wall around the rest of the process: of a
 * package that needs more, Node ends the thread alone at best. When the memory runs out while a
 * `Map` grows, it ends the whole process with every bot in it ("FATAL ERROR ... heap out of
 * memory", seen with Node 22.24). Only a process of its own would be a wall. The one that keeps the memories may take as much: it goes through weeks of minutes.
 * `apps/bot/deploy/aws/memory.test.mjs` checks that the container has room for both.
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

export interface PackageThread {
  /** Resolves with how it ended, in words. Never rejects. */
  ended: Promise<string>
  end(): void
}

const isBundled = import.meta.url.endsWith(".mjs")
const mainOf = (name: string): URL =>
  new URL(`${name}.${isBundled ? "mjs" : "ts"}`, import.meta.url)

/** @param env The bot's own settings. Of these the thread gets the names of the packages, and no key. */
export const packageStarter =
  (env: Env, main = mainOf("package-odds-main")) =>
  (): PackageThread =>
    begin("package-odds", main, only(env, ["CONTRACT_PACKAGES", "NODE_ENV"]))

/** What the thread that keeps memories gets of the bot's settings: where the documents are, and the names of the packages. */
const FOR_MEMORIES = [
  "CONTRACT_PACKAGES",
  "BLOB_READ_WRITE_TOKEN",
  "DOCUMENTS_BUCKET",
  "AWS_REGION",
  "NODE_ENV",
]

export const memoryStarter =
  (env: Env, main = mainOf("package-memory-main")) =>
  (wanted: readonly WantsMemory[]): PackageThread =>
    begin("package-memory", main, only(env, FOR_MEMORIES), { wanted })

/** These settings, as far as they are set: a worker gets the text "undefined" for one that is not. */
const only = (env: Env, names: readonly string[]): Env =>
  Object.fromEntries(
    names.flatMap((name) =>
      env[name] === undefined ? [] : [[name, env[name]]]
    )
  )

function begin(
  name: string,
  main: URL,
  env: Env,
  workerData?: unknown
): PackageThread {
  const worker = new Worker(main, {
    name,
    env,
    workerData,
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

/**
 * Starts the thread that keeps the memories when a model first wants one, and again a minute
 * after it ended: a memory has to be made every day, also when nobody asks for it again.
 *
 * Nothing watches how long a `make` takes. One that never comes back keeps that thread and a
 * processor busy until the bot is started again. No model then gets newer numbers, the log says
 * nothing of it, and it shows in what the models say about the age of their memory.
 */
export function keepMemoryThread(
  wire: PackageWire,
  start: (wanted: readonly WantsMemory[]) => PackageThread,
  after: (ms: number, run: () => void) => unknown,
  log: Log
): void {
  /** What was ever wanted. A thread that is started again hears nothing of it any more. */
  const wanted = new Map<string, WantsMemory>()
  let isThere = false
  const begin = (): void => {
    log("info", "What the packages of contract types remember is being read.", {
      event: "packages",
    })
    void start([...wanted.values()]).ended.then((how) => {
      log(
        "error",
        `The thread that keeps what the packages of contract types remember is gone. ${how} It is started again in a minute. Until then no model gets newer numbers.`,
        { event: "packages" }
      )
      after(START_AGAIN_MS, begin)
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
