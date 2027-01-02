/** The real threads of the bot's process, as Node has them. What they do is in `threads.ts`. */
import {
  BroadcastChannel,
  isMainThread,
  Worker,
  workerData,
} from "node:worker_threads"

import type { CrewNews } from "./crew"
import { redact } from "./redact"
import type { ThreadTask, Wire } from "./threads"

/** A channel that every thread of this process can open by its name. It keeps no thread alive. */
export function channelWire(name: string): Wire {
  const channel = new BroadcastChannel(name)
  channel.unref()
  return {
    post: (news) => {
      channel.postMessage(news)
    },
    onNews: (listener) => {
      channel.onmessage = (event) => {
        listener((event as { data: CrewNews }).data)
      }
    },
  }
}

/** What this thread was started for. Null in the first one. */
export const taskOfThread = (): ThreadTask | null =>
  isMainThread ? null : (workerData as ThreadTask)

/**
 * Starts a thread with the same file that this one began with. Resolves with its exit
 * code when it is gone, and never rejects.
 */
export const workersOf =
  (url: string) =>
  (task: ThreadTask): Promise<number> =>
    new Promise((resolve) => {
      const worker = new Worker(new URL(url), {
        workerData: task,
        // The bundle is plain JavaScript. The loader for TypeScript would cost each thread more memory than the bot does.
        ...(url.endsWith(".mjs") && { execArgv: [] }),
      })
      // `crash.ts` in the thread has written down what it could. This is for an end without a word, such as no memory left.
      worker.on("error", (error) => {
        process.stderr.write(`${redact(String(error))}\n`)
      })
      worker.on("exit", resolve)
    })

/** Resolves once the lines of this thread have left it. A thread that ends sooner loses them. */
export const linesWritten = (): Promise<void> =>
  new Promise((resolve) => {
    process.stdout.write("", () => {
      resolve()
    })
  })
