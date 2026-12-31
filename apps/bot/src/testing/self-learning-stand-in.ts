/**
 * What a test starts in place of `self-learning-main.ts`. The first series of its order
 * says what it does. A test that waits for something in here opens `EVENTS` in the folder
 * for temporary files: the process sends what happens there, and it closes when the
 * process is gone.
 */
import { readdirSync, readFileSync } from "node:fs"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import type {
  SelfLearningOrder,
  SelfLearningReport,
} from "@ktrader/live/jobs/self-learning"
import { kalshiAnswers } from "@ktrader/live/testing/kalshi-answers"

export const EVENTS = "events.sock"

/** What the process knows about itself, beside a report. */
export interface About {
  env: Record<string, string>
  /** What Node itself was started with. */
  flags: string[]
  /** Of each of its threads. Null where the system does not say. */
  niceness: number[] | null
  /** Who goes first when memory runs out: 1,000 is the most. */
  oomScore: number | null
}

const NOTHING: SelfLearningReport = {
  state: "up_to_date",
  problem: null,
  moved: { usual: {}, nightly: {}, nights: {} },
  daysRead: 0,
}

/** The 19th field in "/proc/<pid>/stat". The second one is a name and may hold blanks. */
const nicenessIn = (stat: string): number =>
  Number(stat.replace(/^.*\) /s, "").split(" ")[16])

function about(): About {
  const isLinux = process.platform === "linux"
  return {
    env: { ...process.env } as Record<string, string>,
    flags: process.execArgv,
    niceness: isLinux
      ? readdirSync("/proc/self/task").map((id) =>
          nicenessIn(readFileSync(`/proc/self/task/${id}/stat`, "utf8"))
        )
      : null,
    oomScore: isLinux
      ? Number(readFileSync("/proc/self/oom_score_adj", "utf8"))
      : null,
  }
}

/** The real process, with somebody else in the place of Kalshi. */
async function learnFrom(kalshi: typeof globalThis.fetch): Promise<void> {
  globalThis.fetch = kalshi
  // The documents are in the folder of the repository that a process runs in.
  process.chdir(tmpdir())
  await import("../self-learning-main")
}

const ROLES: Record<string, (order: SelfLearningOrder) => unknown> = {
  tells: () =>
    process.stdout.write(
      `a line of a library\n${JSON.stringify({ ...NOTHING, about: about() })}\n`
    ),
  babbles: () => process.stdout.write('{"state":"splendid"}\n'),
  crashes: () => {
    throw new Error("The stand-in crashed.")
  },
  /** As the kernel ends it when the container has no memory left. */
  dies: () => process.kill(process.pid, "SIGKILL"),
  fills: () => {
    const kept: number[][] = []
    for (;;) kept.push(Array.from({ length: 100_000 }, Math.random))
  },
  /** Hears neither that it is told to end nor that the bot is gone. */
  hangs: () => {
    const events = connect(join(tmpdir(), EVENTS))
    process.on("SIGTERM", () => events.write("told to end\n"))
    events.write("ready\n")
  },
  learns: ({ now }) =>
    learnFrom(kalshiAnswers({ now: () => now + performance.now() }).fetch),
  /** Kalshi never answers. */
  waits: () => {
    const events = connect(join(tmpdir(), EVENTS))
    return learnFrom((_, init) => {
      events.write("asked\n")
      return new Promise((_done, fail) =>
        init?.signal?.addEventListener("abort", () =>
          fail(new Error("aborted"))
        )
      )
    })
  },
}

const [, main, words = ""] = process.argv
// A test loads this file too, for what it exports.
if (main === fileURLToPath(import.meta.url)) {
  const order = JSON.parse(words) as SelfLearningOrder
  await ROLES[order.usual[0] ?? ""]?.(order)
}
