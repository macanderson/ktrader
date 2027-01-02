/** When the process with the packages is started, ended and started again. The real one runs in `deploy/bundle.test.mjs`. */
import { expect, it } from "vitest"

import type { Log } from "./log"
import type { WantsMemory } from "./package-memory"
import type { PackageAsk, PackageNews } from "./package-odds"
import {
  HANGS_MS,
  keepMemoryProcess,
  keepPackageProcess,
  START_AGAIN_MS,
} from "./package-process"
import { market } from "./testing/bench"

/** The first thread of a process. */
function firstThread() {
  const threads: { isEnded: boolean; end: (how: string) => void }[] = []
  const lines: string[] = []
  let now = 0
  let hear: (news: PackageNews) => void = () => undefined
  const log: Log = (_level, message) => lines.push(message)
  keepPackageProcess(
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

it("starts the process that keeps memories when a model wants one and not before, and again after it ended", async () => {
  const starts: {
    wanted: readonly WantsMemory[]
    end: (how: string) => void
  }[] = []
  const later: { ms: number; run: () => void }[] = []
  const lines: string[] = []
  let hear: (news: PackageNews) => void = () => undefined
  keepMemoryProcess(
    { post: () => undefined, onNews: (listener) => (hear = listener) },
    (wanted) => {
      let end: (how: string) => void = () => undefined
      const ended = new Promise<string>((resolve) => (end = resolve))
      starts.push({ wanted, end })
      return { ended, end: () => undefined }
    },
    (ms, run) => later.push({ ms, run }),
    (_level, message) => lines.push(message)
  )
  const about = { from: "me", now: 0, minuteTs: null }
  // Questions, as every strategy of a package asks them, start nothing.
  hear({ kind: "ask", ...about, spec: market(), quote: null, index: [] })
  hear({ kind: "heard", index: [] })
  expect(starts).toEqual([])
  const wants = (contractTypeId: string): WantsMemory => ({
    ...{ kind: "wants", contractTypeId, modelVersion: "1" },
  })
  hear(wants("a"))
  hear(wants("a"))
  hear(wants("b"))
  expect(starts.map(({ wanted }) => wanted)).toEqual([[wants("a")]])
  starts[0]?.end("It ended with code 1. Out of memory.")
  await Promise.resolve()
  expect(lines.join(" ")).toContain("Out of memory")
  expect(starts).toHaveLength(1)
  expect(later).toMatchObject([{ ms: START_AGAIN_MS }])
  // Nobody has to ask again: it is told all that was wanted.
  later[0]?.run()
  expect(starts.at(-1)?.wanted).toEqual([wants("a"), wants("b")])
})
