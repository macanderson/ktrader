/** When the thread with the packages is started, ended and started again. The real one runs in `deploy/bundle.test.mjs`. */
import { expect, it } from "vitest"

import type { Log } from "./log"
import type { PackageAsk, PackageNews } from "./package-odds"
import { HANGS_MS, keepPackageThread, START_AGAIN_MS } from "./package-thread"
import { market } from "./testing/bench"

/** The first thread of a process. */
function firstThread() {
  const threads: { isEnded: boolean; end: (how: string) => void }[] = []
  const lines: string[] = []
  let now = 0
  let hear: (news: PackageNews) => void = () => undefined
  const log: Log = (_level, message) => lines.push(message)
  keepPackageThread(
    {
      post: () => undefined,
      onNews: (listener) => {
        hear = listener
      },
    },
    () => {
      let end: (how: string) => void = () => undefined
      const ended = new Promise<string>((resolve) => (end = resolve))
      const thread = { isEnded: false, end }
      threads.push(thread)
      return {
        ended,
        end: () => {
          thread.isEnded = true
          end("It was ended.")
        },
      }
    },
    () => now,
    log
  )
  const about = { from: "me", now: 0, minuteTs: null }
  const ask: PackageAsk = {
    ...{ kind: "ask", ...about, spec: market(), quote: null, index: [] },
  }
  return {
    threads,
    lines,
    async ask(at: number) {
      now = at
      hear(ask)
      await Promise.resolve()
    },
    answer() {
      const says = { problem: "" }
      hear({
        ...{ kind: "answer", to: "me", now: 0, minuteTs: null },
        ...{ ticker: "TEST-1", says },
      })
    },
  }
}

it("starts it at the first question and not before, once for all who ask", async () => {
  const first = firstThread()
  expect(first.threads).toHaveLength(0)
  await first.ask(0)
  await first.ask(1)
  expect(first.threads).toHaveLength(1)
})

it("ends one that gives no answer for a minute, and starts another", async () => {
  const first = firstThread()
  await first.ask(0)
  await first.ask(1_000)
  await first.ask(HANGS_MS + 999)
  expect(first.threads[0]?.isEnded).toBe(false)
  // An answer begins the minute anew.
  first.answer()
  await first.ask(HANGS_MS + 1_000)
  expect(first.threads[0]?.isEnded).toBe(false)
  await first.ask(2 * HANGS_MS + 1_000)
  expect(first.threads[0]?.isEnded).toBe(true)
  expect(first.lines.join(" ")).toContain("gave no answer for 60 seconds")
  await first.ask(2 * HANGS_MS + 1_001)
  expect(first.threads).toHaveLength(2)
})

it("starts one again that ended by itself, and not at every question", async () => {
  const first = firstThread()
  await first.ask(0)
  first.threads[0]?.end("It ended with code 1. Out of memory.")
  await first.ask(1)
  await first.ask(START_AGAIN_MS - 1)
  expect(first.threads).toHaveLength(1)
  expect(first.lines.join(" ")).toContain("Out of memory")
  await first.ask(START_AGAIN_MS)
  expect(first.threads).toHaveLength(2)
})
