/**
 * Starts the process that learns in place of the web app (`self-learning-main.ts`) and says
 * how it ended. `self-learning.ts` decides when, and ends one that takes too long.
 *
 * It can neither hold up a trade nor make one:
 * - It has the lowest priority, and it is the first to go when memory runs out.
 * - Of the bot's settings it gets those in `PASSED_ON`, and no key for Kalshi. That is why
 *   this is `spawn`: `fork` would hand on `--env-file`, and with it every key.
 * - It ends with the bot. In the container the bot is process 1, and the kernel ends the
 *   others with it. Elsewhere the process sees its input close.
 */
import { spawn } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { once } from "node:events"
import { createRequire } from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"

import {
  isCount,
  isMoment,
  isText,
  oneOf,
  orNull,
  recordOf,
  shape,
} from "@ktrader/db/check"
import type {
  SelfLearningOrder,
  SelfLearningProgress,
  SelfLearningReport,
} from "@ktrader/live/jobs/self-learning"

import type { Env } from "./config"

/** Where the documents are, and what Node and tsx need to run. */
const PASSED_ON = [
  "BLOB_READ_WRITE_TOKEN",
  "DOCUMENTS_BUCKET",
  "AWS_REGION",
  "NODE_ENV",
  "PATH",
  "TMPDIR",
]
/**
 * Twice what a turn needs at most: six hours of hourly contracts with 200 price levels each
 * fit into 96 and not into 80. With all else the process takes about 230 MB of what the
 * container may use (`apps/bot/deploy/aws/ktrader-bot@.service`), and up to 100 MB more while
 * it holds saved days of those contracts (`jobs/saved-bars.ts`), most of it outside this heap.
 * `apps/bot/deploy/aws/memory.test.mjs` checks that the container has room for it.
 */
const HEAP_MB = 192
/** Of what it writes, the end is kept: the report, or how it crashed. */
const LAST_WORDS = 10_000

/**
 * Before Node starts its threads, because on Linux a priority belongs to a thread, and a
 * new one has that of the thread which started it. A crash leaves no copy of the memory
 * on the disk. Only Linux has the file that names who goes first when memory runs out.
 */
export const lastInLine = (niceness: number): string =>
  `ulimit -c 0; { echo 1000 > /proc/self/oom_score_adj; } 2>/dev/null; exec nice -n ${niceness} "$0" "$@"`

/** Looked for when it is needed: what only runs JavaScript has none. */
export const tsxLoader = (): string =>
  pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href
/** By way of `src`, because in the image this file is a part of `bundle/process.mjs`. */
const MAIN = fileURLToPath(
  new URL("../src/self-learning-main.ts", import.meta.url)
)

export interface SelfLearningEnd {
  /** Null when it ended without one: it crashed, was ended or did not even start. */
  report: SelfLearningReport | null
  /** For the server's log: the report with what the turn has used, or how it ended without one. */
  detail: string
  /** Whether it ended because memory ran out: that of the container, or its own heap. */
  isOutOfMemory?: boolean
}

export interface SelfLearningProcess {
  /** Never rejects. */
  ended: Promise<SelfLearningEnd>
  /** Asks it to end. It then gives the lease back first. */
  end(): void
  /** For one that does not end when it is asked to. */
  kill(): void
}

const isReport = shape<SelfLearningReport>({
  state: oneOf({ up_to_date: true, behind: true, busy: true }),
  problem: orNull(isText),
  moved: shape<SelfLearningProgress>({
    usual: recordOf(isMoment),
    nightly: recordOf(isMoment),
    nights: recordOf(isMoment),
  }),
  daysRead: isCount,
})

/** The report in the last line of what it wrote. */
function reportIn(words: string): SelfLearningReport | null {
  try {
    const said: unknown = JSON.parse(words.trim().split("\n").at(-1) ?? "")
    return isReport(said) ? said : null
  } catch {
    return null
  }
}

/** @param env The bot's own settings. @param main What to run: a test has shorter ones. */
export const selfLearningStarter =
  (env: Env, main = MAIN) =>
  (order: SelfLearningOrder): SelfLearningProcess => {
    const child: ChildProcess = spawn(
      "/bin/sh",
      [
        ...["-c", lastInLine(19), process.execPath],
        ...[`--max-old-space-size=${HEAP_MB}`, "--import", tsxLoader()],
        ...[main, JSON.stringify(order)],
      ],
      {
        env: Object.fromEntries(PASSED_ON.map((name) => [name, env[name]])),
        stdio: ["pipe", "pipe", "pipe"],
      }
    )
    // An error that nobody hears ends the process that it happens in, and that is the bot.
    // There are no pipes when the bot cannot open another file.
    for (const one of [child, child.stdin, child.stdout, child.stderr])
      one?.on("error", () => undefined)
    const words = { said: "", complained: "" }
    let isKilledHere = false
    child.stdout?.setEncoding("utf8").on("data", (part: string) => {
      words.said = (words.said + part).slice(-LAST_WORDS)
    })
    child.stderr?.setEncoding("utf8").on("data", (part: string) => {
      words.complained = (words.complained + part).slice(-LAST_WORDS)
    })
    const hasEnded = async (): Promise<SelfLearningEnd> => {
      try {
        // Not "close" of the process: esbuild, which tsx starts, shares its error output and can outlive it.
        const [[code, signal]] = await Promise.all([
          once(child, "exit") as Promise<[number | null, string | null]>,
          child.stdout && once(child.stdout, "close").catch(() => undefined),
        ])
        const report = code === 0 ? reportIn(words.said) : null
        return {
          report,
          detail: report
            ? words.said.trim()
            : `It ended with ${signal ?? `exit code ${code}`}. ${words.complained.trim()}`,
          // The kernel says nothing. But nobody else kills a process in the container.
          isOutOfMemory:
            (signal === "SIGKILL" && !isKilledHere) ||
            words.complained.includes("heap out of memory"),
        }
      } catch (error) {
        return { report: null, detail: `It did not run: ${String(error)}` }
      }
    }
    return {
      ended: hasEnded(),
      end: () => void child.kill("SIGTERM"),
      kill: () => {
        isKilledHere = true
        child.kill("SIGKILL")
      },
    }
  }
