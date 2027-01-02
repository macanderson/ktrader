import type * as NodeFs from "node:fs"
import { spawn } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { hostname } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { BEAT_EVERY, LockError, STALE_AFTER, takeLock } from "./lock"
import type { Lock } from "./lock"
import { cleanFolders, tempFolder } from "./testing/files"

const T = Date.parse("2027-01-05T17:00:00Z")

/** Runs once, right before the next folder is moved: what another process does in between. */
const between = vi.hoisted(() => ({ run: null as (() => void) | null }))

/** Gets every folder right after it was made, before anything is in it. */
const seen = vi.hoisted(() => ({
  made: null as ((folder: string) => void) | null,
}))

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>()
  const renameSync: typeof fs.renameSync = (from, to) => {
    const run = between.run
    between.run = null
    run?.()
    fs.renameSync(from, to)
  }
  const mkdirSync = ((...args: Parameters<typeof fs.mkdirSync>) => {
    const made = fs.mkdirSync(...args)
    seen.made?.(String(args[0]))
    return made
  }) as typeof fs.mkdirSync
  const own = { renameSync, mkdirSync }
  return { ...fs, ...own, default: { ...fs, ...own } }
})

afterEach(() => {
  between.run = null
  seen.made = null
  cleanFolders()
})

/** A lock left behind by somebody else, last touched at `touchedTs`. */
function leave(dir: string, owner: object, touchedTs: number): void {
  mkdirSync(join(dir, "lock"))
  const file = join(dir, "lock", "owner.json")
  writeFileSync(file, JSON.stringify(owner))
  utimesSync(file, touchedTs / 1_000, touchedTs / 1_000)
}

/** The number of a process that has just ended. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""])
  await new Promise((resolve) => child.once("exit", resolve))
  return child.pid ?? 0
}

describe("the lock that keeps two recorders apart", () => {
  it("lets the first recorder in and turns the second away, with what to do", () => {
    const dir = tempFolder()
    takeLock(dir, T)
    expect(() => takeLock(dir, T + 1_000)).toThrow(LockError)
    expect(() => takeLock(dir, T + 1_000)).toThrow(
      `Another recorder is already writing to ${dir} (process ${process.pid} on ${hostname()}). Stop it first, or give this one its own RECORDER_DATA_DIR.`
    )
  })

  it("stays taken for as long as its owner touches it", () => {
    const dir = tempFolder()
    const lock = takeLock(dir, T)
    for (let now = T; now < T + 10 * STALE_AFTER; now += BEAT_EVERY) {
      expect(lock.beat(now)).toBe(true)
      expect(() => takeLock(dir, now + BEAT_EVERY - 1)).toThrow(LockError)
    }
  })

  it("is free again after a clean stop", () => {
    const dir = tempFolder()
    const lock = takeLock(dir, T)
    lock.release()
    expect(existsSync(join(dir, "lock"))).toBe(false)
    takeLock(dir, T + 1).release()
  })

  it("is taken over from a recorder that died without a word", () => {
    const dir = tempFolder()
    const owner = { token: "old", pid: process.pid, host: "elsewhere" }
    leave(dir, owner, T)
    // Still fresh: the other one may be alive on another machine.
    expect(() => takeLock(dir, T + STALE_AFTER)).toThrow(LockError)
    const lock = takeLock(dir, T + STALE_AFTER + 1)
    expect(lock.beat(T + STALE_AFTER + 2)).toBe(true)
    const now = JSON.parse(
      readFileSync(join(dir, "lock", "owner.json"), "utf8")
    ) as { token: string; pid: number }
    expect(now.token).not.toBe("old")
    expect(now.pid).toBe(process.pid)
  })

  it("is taken over at once when its owner's process is gone from this machine", async () => {
    const dir = tempFolder()
    leave(dir, { token: "old", pid: await deadPid(), host: hostname() }, T)
    takeLock(dir, T + 1)
  })

  it("is not taken from a living process on this machine, however short the wait", () => {
    const dir = tempFolder()
    // Process 1 always lives, and may not be signalled by us: that counts as alive.
    leave(dir, { token: "old", pid: 1, host: hostname() }, T)
    expect(() => takeLock(dir, T + 1)).toThrow("process 1 on")
  })

  it("is taken over when it was last touched in a future that a wrong clock made up", () => {
    const dir = tempFolder()
    leave(dir, { token: "old", pid: 1, host: "elsewhere" }, T + 60 * 60_000)
    takeLock(dir, T)
    const near = tempFolder()
    // Two clocks may differ a little.
    leave(near, { token: "old", pid: 1, host: "elsewhere" }, T + 1_000)
    expect(() => takeLock(near, T)).toThrow(LockError)
  })

  it("is taken over when it was left half made, once it is old", () => {
    const dir = tempFolder()
    mkdirSync(join(dir, "lock"))
    utimesSync(join(dir, "lock"), T / 1_000, T / 1_000)
    expect(() => takeLock(dir, T + 1_000)).toThrow(
      `Another recorder is already writing to ${dir}. Stop it first`
    )
    takeLock(dir, T + STALE_AFTER + 1)
  })

  it("is taken over by one of two that find it dead at the same moment", () => {
    for (const owner of [
      { token: "old", pid: 1, host: "elsewhere" },
      // Half made, so it does not say whose it was.
      null,
    ]) {
      const dir = tempFolder()
      if (owner) leave(dir, owner, T)
      else {
        mkdirSync(join(dir, "lock"))
        utimesSync(join(dir, "lock"), T / 1_000, T / 1_000)
      }
      const now = T + STALE_AFTER + 1
      let first: Lock | null = null
      between.run = () => {
        first = takeLock(dir, now)
      }
      expect(() => takeLock(dir, now)).toThrow(LockError)
      expect((first as Lock | null)?.beat(now + 1)).toBe(true)
      expect(readdirSync(dir)).toEqual(["lock"])
    }
  })

  it("never stands there without an owner, when another one could take it for a dead lock", () => {
    const dir = tempFolder()
    // Another process that read a dead owner moves whatever lock is there aside.
    seen.made = (folder) => {
      if (folder === join(dir, "lock"))
        renameSync(folder, join(dir, "taken-away"))
    }
    const lock = takeLock(dir, T)
    expect(lock.beat(T + 1)).toBe(true)
    expect(readdirSync(dir)).toEqual(["lock"])
  })

  it("turns away without a trace", () => {
    const dir = tempFolder()
    takeLock(dir, T)
    expect(() => takeLock(dir, T + 1)).toThrow(LockError)
    expect(readdirSync(dir)).toEqual(["lock"])
  })

  it("tells its old owner to stop when another recorder took it over", () => {
    const dir = tempFolder()
    const first = takeLock(dir, T)
    // The first one hung for a long time, as after a suspended machine.
    const second = takeLock(dir, T + STALE_AFTER + 1)
    expect(first.beat(T + STALE_AFTER + 2)).toBe(false)
    expect(second.beat(T + STALE_AFTER + 2)).toBe(true)
    // And it does not remove a lock that is no longer its own.
    first.release()
    expect(existsSync(join(dir, "lock", "owner.json"))).toBe(true)
    expect(second.beat(T + STALE_AFTER + 3)).toBe(true)
  })
})
