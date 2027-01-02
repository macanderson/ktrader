import type * as NodeFs from "node:fs"
import {
  appendFileSync,
  existsSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { HOUR, hourOf } from "./format"
import type { Line } from "./format"
import { Journal, restartGapId } from "./journal"
import type { ClosedHour } from "./journal"
import { clockLine } from "./testing/clock"
import { cleanFolders, only, tempFolder, walLines } from "./testing/files"

/** Bytes that still fit on the disk. A full disk takes a part first and fails with the next write. */
const disk = vi.hoisted(() => ({ room: Infinity }))

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof NodeFs>()
  const { promisify } = await import("node:util")
  const real = promisify(fs.write) as (
    ...args: unknown[]
  ) => Promise<{ bytesWritten: number }>
  const write = Object.assign((): void => undefined, {
    [promisify.custom]: async (
      fd: number,
      data: Uint8Array,
      offset: number,
      length: number,
      position: number
    ) => {
      if (disk.room === 0) throw new Error("ENOSPC: no space left on device")
      const fits = Math.min(length, disk.room)
      disk.room -= fits
      return real(fd, data, offset, fits, position)
    },
  })
  return { ...fs, write, default: { ...fs, write } }
})

afterEach(() => {
  disk.room = Infinity
  cleanFolders()
})

const START = Date.parse("2026-12-28T15:10:00Z")

const trade = (seenTs: number, id = "t"): Line => ({
  t: "trade",
  ts: seenTs - 5,
  seenTs,
  sentTs: seenTs - 2,
  seq: 1,
  msg: { trade_id: id, market_ticker: "KXBTC15M-A", count_fp: "1.00" },
})

async function open(dir: string, now: number) {
  const closed: ClosedHour[] = []
  const errors: Error[] = []
  const { journal, recovered } = await Journal.open(
    {
      dir,
      onClosed: (hour) => closed.push(hour),
      onError: (error) => errors.push(error),
    },
    now
  )
  return { journal, recovered, closed, errors }
}

const fileOf = (dir: string, ts: number, stream = "KXBTC15M"): string =>
  join(dir, `${hourOf(ts)}.${stream}.ndjson`)

describe("the write-ahead files", () => {
  it("starts every file with a header that says what it is", async () => {
    const dir = tempFolder()
    const { journal } = await open(dir, START)
    journal.add("KXBTC15M")
    journal.roll(START)
    await journal.flush()
    expect(walLines(fileOf(dir, START))).toEqual([
      {
        t: "header",
        ts: null,
        seenTs: START,
        format: 1,
        stream: "KXBTC15M",
        hour: "2026-12-28T15",
        recorder: "0.1.0",
        bookPrices: "yes",
        sealedUntilTs: Date.parse("2027-01-25T16:00:00Z"),
      },
    ])
    await journal.close()
  })

  it("puts every line on the disk at the next flush, in the order it came", async () => {
    const dir = tempFolder()
    const { journal } = await open(dir, START)
    journal.add("KXBTC15M")
    for (let i = 0; i < 500; i++) journal.write("KXBTC15M", trade(START + i))
    expect(journal.backlogBytes).toBeGreaterThan(0)
    await journal.flush()
    expect(journal.backlogBytes).toBe(0)
    const lines = walLines(fileOf(dir, START))
    expect(lines).toHaveLength(501)
    expect(lines.slice(1).map(({ seenTs }) => seenTs)).toEqual(
      Array.from({ length: 500 }, (_, i) => START + i)
    )
    await journal.close()
  })

  it("loses at most what came since the last flush when the process dies", async () => {
    const dir = tempFolder()
    const first = await open(dir, START)
    first.journal.add("KXBTC15M")
    first.journal.write("KXBTC15M", trade(START + 1, "kept-1"))
    first.journal.write("KXBTC15M", trade(START + 2, "kept-2"))
    await first.journal.flush()
    // These two never reach the disk: the process dies before the timer fires.
    first.journal.write("KXBTC15M", trade(START + 150, "lost-1"))
    first.journal.write("KXBTC15M", trade(START + 180, "lost-2"))

    const second = await open(dir, START + 5_000)
    expect(second.recovered.get("KXBTC15M")).toEqual({
      lastSeenTs: START + 2,
      cutBytes: 0,
    })
    const ids = only(walLines(fileOf(dir, START)), "trade").map(
      ({ msg }) => msg.trade_id
    )
    expect(ids).toEqual(["kept-1", "kept-2"])
    await second.journal.close()
  })

  it("cuts off a line that was only half written", async () => {
    const dir = tempFolder()
    const first = await open(dir, START)
    first.journal.add("KXBTC15M")
    first.journal.write("KXBTC15M", trade(START + 1))
    await first.journal.close()
    appendFileSync(fileOf(dir, START), '{"t":"trade","ts":17,"seenT')

    const second = await open(dir, START + 1_000)
    expect(second.recovered.get("KXBTC15M")).toEqual({
      lastSeenTs: START + 1,
      cutBytes: 27,
    })
    second.journal.add("KXBTC15M")
    second.journal.write("KXBTC15M", trade(START + 2_000))
    await second.journal.close()
    const lines = walLines(fileOf(dir, START))
    expect(lines.map(({ t }) => t)).toEqual(["header", "trade", "trade"])
  })

  it("continues the file of the running hour after a restart, without a second header", async () => {
    const dir = tempFolder()
    const first = await open(dir, START)
    first.journal.add("KXBTC15M")
    first.journal.write("KXBTC15M", trade(START + 1))
    await first.journal.close()

    const second = await open(dir, START + 60_000)
    expect(second.closed).toEqual([])
    second.journal.add("KXBTC15M")
    second.journal.write("KXBTC15M", trade(START + 60_001))
    await second.journal.close()
    expect(walLines(fileOf(dir, START)).map(({ t }) => t)).toEqual([
      "header",
      "trade",
      "trade",
    ])
  })

  it("closes an hour that an earlier run left open, with a gap marker", async () => {
    const dir = tempFolder()
    const first = await open(dir, START)
    first.journal.add("KXBTC15M")
    first.journal.write("KXBTC15M", trade(START + 1))
    await first.journal.close()

    const later = START + 3 * HOUR
    const second = await open(dir, later)
    expect(second.closed).toEqual([
      { stream: "KXBTC15M", hour: "2026-12-28T15", path: fileOf(dir, START) },
    ])
    const lines = walLines(fileOf(dir, START))
    expect(lines.slice(2)).toEqual([
      {
        t: "gap",
        ts: null,
        seenTs: later,
        id: restartGapId(START + 1),
        cause: "restart",
        fromTs: START + 1,
      },
      { t: "end", ts: null, seenTs: later, lines: 3 },
    ])
    await second.journal.close()
  })

  it.each([1, 2_000])(
    "does not take %d lines about the clock for a sign that nothing was missed until then",
    async (many) => {
      const dir = tempFolder()
      const first = await open(dir, START)
      first.journal.add("KXBTC15M")
      first.journal.write("KXBTC15M", trade(START + 1))
      for (let i = 0; i < many; i++)
        first.journal.write("KXBTC15M", clockLine(START + 2 + i))
      await first.journal.close()

      const second = await open(dir, START + 3 * HOUR)
      expect(only(walLines(fileOf(dir, START)), "gap")).toMatchObject([
        { cause: "restart", fromTs: START + 1 },
      ])
      await second.journal.close()
    }
  )

  it("closes the old hour too when the hour turns between the start and the first line", async () => {
    const dir = tempFolder()
    const first = await open(dir, START)
    first.journal.add("KXBTC15M")
    first.journal.write("KXBTC15M", trade(START + 1))
    await first.journal.close()

    const second = await open(dir, START + 49 * 60_000)
    second.journal.add("KXBTC15M")
    second.journal.roll(START + HOUR)
    expect(second.closed.map(({ hour }) => hour)).toEqual(["2026-12-28T15"])
    expect(walLines(fileOf(dir, START)).at(-1)).toMatchObject({ t: "end" })
    await second.journal.close()
  })

  it("hands on an hour that was closed properly as it is", async () => {
    const dir = tempFolder()
    const first = await open(dir, START)
    first.journal.add("KXBTC15M")
    first.journal.write("KXBTC15M", trade(START + 1))
    first.journal.roll(START + HOUR)
    await first.journal.flush()
    const before = walLines(fileOf(dir, START))
    expect(first.closed).toHaveLength(1)

    // The process died before the hour was compressed.
    const second = await open(dir, START + HOUR + 1)
    expect(second.closed.map(({ hour }) => hour)).toEqual(["2026-12-28T15"])
    expect(walLines(fileOf(dir, START))).toEqual(before)
    await first.journal.close()
    await second.journal.close()
  })

  it("ends an hour with a count of its lines and hands it on once it is on disk", async () => {
    const dir = tempFolder()
    const { journal, closed } = await open(dir, START)
    const started: string[] = []
    journal.add("KXBTC15M", (hour) => started.push(hour))
    journal.write("KXBTC15M", trade(START + 1))
    journal.write("KXBTC15M", trade(START + HOUR + 5))
    expect(closed).toEqual([])
    await journal.flush()
    expect(closed).toEqual([
      { stream: "KXBTC15M", hour: "2026-12-28T15", path: fileOf(dir, START) },
    ])
    expect(walLines(fileOf(dir, START)).at(-1)).toEqual({
      t: "end",
      ts: null,
      seenTs: START + HOUR + 5,
      lines: 2,
    })
    expect(walLines(fileOf(dir, START + HOUR)).map(({ t }) => t)).toEqual([
      "header",
      "trade",
    ])
    expect(started).toEqual(["2026-12-28T15", "2026-12-28T16"])
    expect(journal.openFiles).toBe(1)
    await journal.close()
  })

  it("makes a file for every stream and hour, even a silent one", async () => {
    const dir = tempFolder()
    const { journal, closed } = await open(dir, START)
    journal.add("KXBTCD")
    journal.add("SPOT")
    journal.roll(START)
    journal.roll(START + HOUR)
    journal.roll(START + 2 * HOUR)
    await journal.flush()
    const names = closed.map(({ stream, hour }) => `${hour} ${stream}`)
    expect(names.sort()).toEqual([
      "2026-12-28T15 KXBTCD",
      "2026-12-28T15 SPOT",
      "2026-12-28T16 KXBTCD",
      "2026-12-28T16 SPOT",
    ])
    expect(walLines(fileOf(dir, START, "SPOT")).map(({ t }) => t)).toEqual([
      "header",
      "end",
    ])
    await journal.close()
  })

  it("never reopens an hour when the clock steps back", async () => {
    const dir = tempFolder()
    const { journal, closed } = await open(dir, START)
    journal.add("KXBTC15M")
    journal.write("KXBTC15M", trade(START))
    journal.write("KXBTC15M", trade(START + HOUR))
    journal.write("KXBTC15M", trade(START + HOUR - 30_000))
    await journal.flush()
    expect(closed).toHaveLength(1)
    expect(
      only(walLines(fileOf(dir, START + HOUR)), "trade").map((l) => l.seenTs)
    ).toEqual([START + HOUR, START + HOUR - 30_000])
    await journal.close()
  })

  it("never writes over a file that is already there", async () => {
    const dir = tempFolder()
    const { journal, errors } = await open(dir, START)
    journal.add("KXBTC15M")
    // Someone put a file where the next hour's file belongs.
    writeFileSync(fileOf(dir, START + HOUR), "precious\n")
    journal.write("KXBTC15M", trade(START + HOUR))
    await journal.flush()
    expect(errors[0]?.message).toContain("EEXIST")
    expect(walLines.bind(null, fileOf(dir, START + HOUR))).toThrow()
    await journal.close().catch(() => undefined)
  })

  it("keeps the lines and writes them again when the disk refuses", async () => {
    const dir = tempFolder()
    const { journal, errors } = await open(dir, START)
    journal.add("KXBTC15M")
    // The folder is gone, as if the disk had been taken away.
    renameSync(dir, `${dir}-away`)
    journal.write("KXBTC15M", trade(START + 1, "a"))
    journal.write("KXBTC15M", trade(START + 2, "b"))
    await journal.flush()
    expect(errors).toHaveLength(1)
    expect(journal.backlogBytes).toBeGreaterThan(0)

    renameSync(`${dir}-away`, dir)
    journal.write("KXBTC15M", trade(START + 3, "c"))
    await journal.flush()
    expect(errors).toHaveLength(1)
    expect(journal.backlogBytes).toBe(0)
    expect(
      only(walLines(fileOf(dir, START)), "trade").map((l) => l.msg.trade_id)
    ).toEqual(["a", "b", "c"])
    await journal.close()
  })

  it("writes every line again after a write that the full disk took only a part of", async () => {
    const dir = tempFolder()
    const { journal, errors } = await open(dir, START)
    journal.add("KXBTC15M")
    await journal.flush()
    disk.room = 1_000
    for (let i = 0; i < 200; i++) journal.write("KXBTC15M", trade(START + i))
    const waiting = journal.backlogBytes
    await journal.flush()
    expect(errors.map(({ message }) => message)).toEqual([
      expect.stringContaining("ENOSPC"),
    ])
    expect(journal.backlogBytes).toBe(waiting)

    disk.room = Infinity
    for (let i = 200; i < 210; i++) journal.write("KXBTC15M", trade(START + i))
    await journal.flush()
    expect(
      walLines(fileOf(dir, START))
        .slice(1)
        .map(({ seenTs }) => seenTs)
    ).toEqual(Array.from({ length: 210 }, (_, i) => START + i))
    await journal.close()
  })

  it("shares one flush between everyone who asks while one is running", async () => {
    const dir = tempFolder()
    const { journal } = await open(dir, START)
    journal.add("KXBTC15M")
    journal.write("KXBTC15M", trade(START + 1))
    const first = journal.flush()
    journal.write("KXBTC15M", trade(START + 2))
    const [second, third] = [journal.flush(), journal.flush()]
    expect(second).toBe(third)
    await Promise.all([first, second])
    expect(walLines(fileOf(dir, START))).toHaveLength(3)
    await journal.close()
  })

  it("closes what is left of a stream that is no longer recorded", async () => {
    const dir = tempFolder()
    const first = await open(dir, START)
    first.journal.add("KXOLD")
    first.journal.write("KXOLD", trade(START + 1))
    await first.journal.close()

    const second = await open(dir, START + 1_000)
    second.journal.add("KXBTC15M")
    second.journal.roll(START + 1_000)
    expect(second.closed).toEqual([])
    second.journal.roll(START + HOUR)
    expect(second.closed.map(({ stream }) => stream)).toContain("KXOLD")
    await second.journal.close()
    expect(readdirSync(dir).filter((name) => name.includes("KXOLD"))).toEqual([
      "2026-12-28T15.KXOLD.ndjson",
    ])
    expect(existsSync(fileOf(dir, START, "KXOLD"))).toBe(true)
  })
})
