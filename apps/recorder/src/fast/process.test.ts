import { fork } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"

import { systemClock } from "@ktrader/live/clock"
import { afterEach, describe, expect, it } from "vitest"

import { MINUTE, SECOND } from "../format"
import type { FastStatus } from "../health"
import { cleanFolders, tempFolder, until } from "../testing/files"
import { ManualClock } from "../testing/manual-clock"
import { fastEnv, FastProcess } from "./process"
import type { Child } from "./process"

afterEach(cleanFolders)

const NOW = Date.UTC(2027, 0, 5, 17, 20)

class FakeChild implements Child {
  readonly killed: string[] = []
  private readonly listeners: Record<string, (value: never) => void> = {}

  on(event: string, listener: (value: never) => void): void {
    this.listeners[event] = listener
  }
  kill(signal: string): void {
    this.killed.push(signal)
  }
  tell(event: "message" | "exit" | "error", value: unknown): void {
    this.listeners[event]?.(value as never)
  }
}

const status = (more: Partial<FastStatus> = {}): FastStatus => ({
  ts: NOW,
  feeds: { "coinbase:BTC": NOW },
  paused: null,
  lastMinute: null,
  folderMb: 1,
  copies: { waiting: { primary: 0, second: 0 }, unpacked: 0, problems: [] },
  ...more,
})

function run(start?: () => Child) {
  const clock = new ManualClock(NOW)
  const children: FakeChild[] = []
  const logs: string[] = []
  const fast = new FastProcess({
    clock,
    log: (_, message) => logs.push(message),
    start:
      start ??
      (() => {
        const child = new FakeChild()
        children.push(child)
        return child
      }),
  })
  return { clock, children, logs, fast }
}

describe("the process of the fast feeds, seen from the recorder", () => {
  it("shows its feeds like those of the other exchanges", () => {
    const { children, fast } = run()
    children[0]?.tell("message", status())
    expect(fast.report()).toMatchObject({
      spot: { "coinbase:BTC": NOW },
      notes: [],
      fast: { running: true, starts: 1 },
    })
  })

  it("says what is wrong in notes", () => {
    const { clock, children, fast } = run()
    children[0]?.tell("message", status())
    clock.advance(50 * SECOND)
    children[0]?.tell("message", status())
    clock.advance(20 * SECOND)
    expect(fast.report().notes).toEqual([
      "No prices are arriving from coinbase BTC.",
    ])
    children[0]?.tell("message", status({ paused: "flood" }))
    expect(fast.report().notes).toEqual([
      "The fast feeds have stopped for a while: flood.",
    ])
    children[0]?.tell("exit", 1)
    expect(fast.report().notes).toEqual([
      "The fast feeds are not recorded: their process is down.",
    ])
  })

  it("starts it again after a crash, waiting longer each time", () => {
    const { clock, children } = run()
    for (const wait of [5, 10, 20]) {
      const before = children.length
      children.at(-1)?.tell("exit", 1)
      clock.advance(wait * SECOND - 1)
      expect(children).toHaveLength(before)
      clock.advance(1)
      expect(children).toHaveLength(before + 1)
    }
  })

  it("ends one that hangs, and survives one that cannot be started", () => {
    const { clock, children } = run()
    clock.advance(MINUTE + 5 * SECOND)
    expect(children[0]?.killed).toEqual(["SIGKILL"])
    const broken = run(() => {
      throw new Error("no more processes")
    })
    broken.clock.advance(MINUTE)
    expect(broken.fast.report().fast.running).toBe(false)
    expect(broken.logs[0]).toContain("no more processes")
  })

  it("says that it is down while it ends after every start, before it can speak", () => {
    const { clock, children, fast } = run()
    for (const wait of [5, 10, 20, 40]) {
      clock.advance(SECOND)
      children.at(-1)?.tell("exit", 1)
      clock.advance(wait * SECOND)
    }
    expect(children).toHaveLength(5)
    expect(fast.report()).toMatchObject({
      notes: ["The fast feeds are not recorded: their process is down."],
      fast: { running: false },
    })
  })

  it("tries again when a later start fails, which brings no exit", () => {
    const { clock, children, fast } = run()
    children[0]?.tell("message", status())
    children[0]?.tell("exit", 1)
    clock.advance(5 * SECOND)
    children[1]?.tell("error", new Error("no more processes"))
    expect(fast.report().fast.running).toBe(false)
    clock.advance(10 * SECOND)
    expect(children).toHaveLength(3)
    children[2]?.tell("message", status())
    expect(fast.report()).toMatchObject({ notes: [], fast: { running: true } })
  })

  it("does not wait for ever when it stops", async () => {
    const { clock, children, fast } = run()
    const stopped = fast.stop()
    expect(children[0]?.killed).toEqual(["SIGTERM"])
    clock.advance(10 * SECOND)
    await stopped
    expect(children[0]?.killed).toEqual(["SIGTERM", "SIGKILL"])
  })

  it("never hands over Kalshi's key", () => {
    expect(
      fastEnv({
        KALSHI_API_KEY_ID: "a",
        KALSHI_PRIVATE_KEY: "b",
        RECORDER_NOTIFY_URL: "c",
        RECORDER_PRIMARY: "s3:x",
      })
    ).toEqual({ RECORDER_PRIMARY: "s3:x" })
  })

  it.each([
    ["crashes", "process.exit(3)"],
    [
      "runs out of memory",
      "const a = []; for (;;) a.push(new Array(1e5).fill(0.5))",
    ],
    ["blocks its own loop", "for (;;);"],
  ])("does not hold up this process when it %s", async (_, code) => {
    const file = join(tempFolder(), "child.mjs")
    writeFileSync(file, code)
    const children: ReturnType<typeof fork>[] = []
    let gone = false
    const fast = new FastProcess({
      clock: systemClock,
      log: () => undefined,
      start: () => {
        const child = fork(file, [], {
          execArgv: ["--max-old-space-size=32"],
          stdio: "ignore",
        })
        child.on("exit", () => (gone = true))
        children.push(child)
        return child
      },
    })
    let longest = 0
    let last = performance.now()
    const timer = setInterval(() => {
      longest = Math.max(longest, performance.now() - last)
      last = performance.now()
    }, 5)
    if (code.startsWith("for")) {
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      children[0]?.kill("SIGKILL")
    }
    await until(() => gone, "the process is gone", 30_000)
    clearInterval(timer)
    expect(longest).toBeLessThan(1_000)
    expect(fast.report().fast.running).toBe(false)
    await fast.stop()
  })
})
