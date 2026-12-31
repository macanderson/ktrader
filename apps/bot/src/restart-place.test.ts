/** The file that says who ran in a place, and what the service on the server has to do for it. Two traders that use it: `journal.test.ts`. */
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { ConfigError } from "./config"
import type { Log } from "./log"
import { openRestartPlace } from "./restart-place"

let folder: string
let said: string[] = []
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "bot-place-"))
  said = []
})
afterEach(() => rm(folder, { recursive: true, force: true }))

const log: Log = (_level, _message, { event }) => void said.push(event)
const env = (name: string) => ({ BOT_PLACE: name, BOT_JOURNAL_DIR: folder })
async function start(name: string, holder: string) {
  const place = await openRestartPlace(env(name), holder, log)
  if (!place) throw new Error("There is no place.")
  return place
}

describe("the place that a service runs the bot in", () => {
  it("knows who ran there before, and lets nobody but the last one go on", async () => {
    const a = await start("x-a", "one")
    expect(a.isLatest()).toBe(true)
    expect(a.ranBefore("one")).toBe(false)
    const b = await start("x-a", "two")
    expect(a.isLatest()).toBe(false)
    expect(b.isLatest()).toBe(true)
    // One that starts and ends before it has the lease leaves the first one's lease to the next.
    const c = await start("x-a", "three")
    expect([c.ranBefore("one"), c.ranBefore("two")]).toEqual([true, true])
    // Never the other way round, or two would take the lease from each other for ever.
    expect([a.ranBefore("two"), b.ranBefore("three")]).toEqual([false, false])
  })

  it("knows the threads of an earlier process that were started again", async () => {
    const a = await start("x-a", "one")
    const b = await start("x-a", "two")
    expect([b.ranBefore("one-2"), b.ranBefore("one-13")]).toEqual([true, true])
    expect(b.ranBefore("other-2")).toBe(false)
    expect(a.ranBefore("two-2")).toBe(false)
    // The threads of the process itself are not from before it: `start.ts` knows them.
    expect(b.ranBefore("two-2")).toBe(false)
  })

  it("has nothing to do with another place on the same disk", async () => {
    const a = await start("x-a", "one")
    const b = await start("x-b", "two")
    expect(b.ranBefore("one")).toBe(false)
    expect([a.isLatest(), b.isLatest()]).toEqual([true, true])
  })

  it("goes to exactly one of two that start at the same moment, and that one knows the other", async () => {
    for (let i = 0; i < 20; i++) {
      const names = [`a${i}`, `b${i}`] as const
      const [a, b] = await Promise.all([
        start(`x-${i}`, names[0]),
        start(`x-${i}`, names[1]),
      ])
      expect(a.isLatest()).not.toBe(b.isLatest())
      expect(b.ranBefore(names[0])).toBe(b.isLatest())
      expect(a.ranBefore(names[1])).toBe(a.isLatest())
    }
  })

  it("is not taken away by a line that was cut off, or by a file that is gone", async () => {
    await appendFile(join(folder, "place.x-a"), "\nhal")
    const a = await start("x-a", "one")
    expect(a.isLatest()).toBe(true)
    await rm(join(folder, "place.x-a"))
    expect(a.isLatest()).toBe(true)
    // The next one finds no trace of the last one, so it waits for that one's lease.
    const b = await start("x-a", "two")
    expect(b.ranBefore("one")).toBe(false)
    expect(a.isLatest()).toBe(false)
  })

  it("counts for nothing when none is named, or without a journal", async () => {
    const { BOT_PLACE } = env("x-a")
    expect(await openRestartPlace(env(" "), "one", log)).toBeNull()
    expect(await openRestartPlace({ BOT_PLACE }, "one", log)).toBeNull()
    expect(said).toEqual([])
  })

  it("is given up when it cannot be noted, and the bot starts all the same", async () => {
    const gone = { BOT_PLACE: "x-a", BOT_JOURNAL_DIR: join(folder, "gone") }
    expect(await openRestartPlace(gone, "one", log)).toBeNull()
    expect(said).toEqual(["place_failed"])
  })

  it("refuses a name that is no file name", async () => {
    for (const name of ["../x", "a b", "%b-%i"])
      await expect(openRestartPlace(env(name), "one", log)).rejects.toThrow(
        ConfigError
      )
  })
})

/** On the server the bot counts on what this file does. */
describe("ktrader-bot@.service", () => {
  const lines = async (): Promise<string[]> => {
    const file = "../deploy/aws/ktrader-bot@.service"
    const text = await readFile(new URL(file, import.meta.url), "utf8")
    return text.split("\n").map((line) => line.trim())
  }
  const indexOf = (all: string[], start: string): number => {
    const at = all.findIndex((line) => line.startsWith(start))
    expect(at, start).toBeGreaterThan(-1)
    return at
  }

  it("ends the last process of a place before it starts another one there", async () => {
    const all = await lines()
    const end = indexOf(all, "ExecStartPre=-/usr/bin/docker rm -f ")
    const start = indexOf(all, "ExecStart=/usr/bin/docker run ")
    expect(end).toBeLessThan(start)
    // The same name, which Docker gives to one container at a time.
    const name = all[end]?.split(" ").at(-1)
    expect(all[start]).toContain(` --name ${name} `)
  })

  it("names the place, one for each start of the server, and gives it the journal", async () => {
    const all = await lines()
    const [, place = ""] =
      /^--env BOT_PLACE=(\S+) \\$/.exec(
        all[indexOf(all, "--env BOT_PLACE=")] ?? ""
      ) ?? []
    // %b is the start of the server and %i is a or b. A copy of the disk on another server has another %b.
    expect(place).toBe("%b-%i")
    const named = place.replace("%b", "0".repeat(32)).replace("%i", "a")
    expect(await openRestartPlace(env(named), "one", log)).not.toBeNull()
    indexOf(all, "--env BOT_JOURNAL_DIR=")
  })
})
