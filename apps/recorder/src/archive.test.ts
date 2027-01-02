import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { Archive, parseManifest } from "./archive"
import {
  DAY,
  fileName,
  hourStart,
  manifestName,
  nightlyName,
  SEAL_RULE,
  writeLine,
} from "./format"
import type { Line } from "./format"
import type { ClosedHour } from "./journal"
import type { Level } from "./log"
import { sha256 } from "./stores"
import { cleanFolders, packedLines, tempFolder } from "./testing/files"
import { ManualClock } from "./testing/manual-clock"
import { testStore } from "./testing/stores"
import type { TestStore } from "./testing/stores"

afterEach(cleanFolders)

const HOUR_NAME = "2026-12-28T15"
const NOW = hourStart(HOUR_NAME) + 3_600_000 + 50
const NAME = fileName("KXBTCD", HOUR_NAME)

interface Setup {
  dir: string
  wal: string
  clock: ManualClock
  primary: TestStore
  second: TestStore
  logs: { level: Level; message: string }[]
  open: (withSecond?: boolean) => Promise<Archive>
  hour: (stream?: string, hour?: string) => ClosedHour
}

function setup(): Setup {
  const root = tempFolder()
  const dir = join(root, "spool")
  const wal = join(root, "wal")
  mkdirSync(wal)
  const clock = new ManualClock(NOW)
  const primary = testStore("primary store")
  const second = testStore("second copy")
  const logs: Setup["logs"] = []
  return {
    dir,
    wal,
    clock,
    primary,
    second,
    logs,
    open: (withSecond = true) =>
      Archive.open({
        dir,
        primary,
        second: withSecond ? second : null,
        clock,
        random: () => 1,
        log: (level, message) => logs.push({ level, message }),
      }),
    hour: (stream = "KXBTCD", hour = HOUR_NAME) => {
      const path = join(wal, `${hour}.${stream}.ndjson`)
      const lines: Line[] = [
        {
          t: "follow",
          ts: null,
          seenTs: hourStart(hour) + 5,
          ticker: `${stream}-A`,
          openTs: null,
          closeTs: null,
        },
        { t: "end", ts: null, seenTs: hourStart(hour) + 3_600_000, lines: 1 },
      ]
      writeFileSync(path, lines.map(writeLine).join(""))
      return { stream, hour, path }
    },
  }
}

const manifestIn = async (store: TestStore, day = "2026-12-28") => {
  const body = await store.read(manifestName(day))
  return body && parseManifest(body)
}

describe("from a finished hour to two copies", () => {
  it("compresses the hour, enters it in the day's manifest and copies it twice", async () => {
    const { open, hour, primary, second, dir } = setup()
    const archive = await open()
    const closed = hour()
    archive.add(closed)
    await archive.settled()

    const body = await primary.read(NAME)
    expect(body).not.toBeNull()
    expect(await second.read(NAME)).toEqual(body)
    expect(packedLines(body ?? new Uint8Array()).map(({ t }) => t)).toEqual([
      "follow",
      "end",
    ])
    const manifest = await manifestIn(primary)
    expect(manifest).toMatchObject({
      format: 1,
      day: "2026-12-28",
      recorder: "0.1.0",
      seal: { days: 28, rule: SEAL_RULE },
      updatedTs: NOW,
    })
    expect(manifest?.files).toEqual([
      {
        name: NAME,
        kind: "hour",
        stream: "KXBTCD",
        hour: HOUR_NAME,
        bytes: body?.length,
        sha256: sha256(body ?? new Uint8Array()),
        sealedUntil: "2027-01-25T16:00:00.000Z",
        stats: expect.objectContaining({ lines: 2, ended: true }) as unknown,
        copies: { primary: true, second: true },
      },
    ])
    expect(await manifestIn(second)).toEqual(manifest)
    // Both copies are confirmed, so this machine lets go of the file.
    expect(existsSync(closed.path)).toBe(false)
    expect(existsSync(join(dir, NAME))).toBe(false)
    expect(existsSync(join(dir, manifestName("2026-12-28")))).toBe(true)
    expect(archive.status()).toEqual({
      waiting: { primary: 0, second: 0 },
      unpacked: 0,
      problems: [],
    })
    expect(archive.held).toBe(0)
    await archive.stop()
  })

  it("returns at once: the recording never waits for a copy", async () => {
    const { open, hour, primary, second, dir } = setup()
    const archive = await open()
    archive.add(hour())
    // `add` has returned, and nothing was compressed or sent yet.
    expect(archive.status().unpacked).toBe(1)
    expect(existsSync(join(dir, NAME))).toBe(false)
    expect(primary.puts.size + second.puts.size).toBe(0)
    await archive.stop()
  })

  it("keeps the file here until both copies are confirmed", async () => {
    const { open, hour, primary, second, dir, clock, logs } = setup()
    second.down = true
    const archive = await open()
    archive.add(hour())
    await archive.settled()

    expect(await primary.read(NAME)).not.toBeNull()
    expect(existsSync(join(dir, NAME))).toBe(true)
    expect((await archive.manifest("2026-12-28"))?.files[0]?.copies).toEqual({
      primary: true,
      second: false,
    })
    expect(archive.status()).toMatchObject({
      waiting: { primary: 0, second: 1 },
      problems: [
        "Copying to the second copy fails: second copy is not reachable. Trying again.",
      ],
    })
    expect(logs.at(-1)?.message).toContain("The recording goes on.")

    second.down = false
    clock.advance(2_000)
    await archive.settled()
    expect(await second.read(NAME)).not.toBeNull()
    expect(existsSync(join(dir, NAME))).toBe(false)
    expect((await manifestIn(primary))?.files[0]?.copies).toEqual({
      primary: true,
      second: true,
    })
    expect(archive.status().problems).toEqual([])
    expect(logs.at(-1)?.message).toBe("Copying to the second copy works again.")
    await archive.stop()
  })

  it("does not trust a copy whose checksum reads back wrong", async () => {
    const { open, hour, primary, dir, clock } = setup()
    primary.damaging = true
    const archive = await open()
    archive.add(hour())
    await archive.settled()
    expect(
      (await archive.manifest("2026-12-28"))?.files[0]?.copies.primary
    ).toBe(false)
    expect(existsSync(join(dir, NAME))).toBe(true)
    expect(archive.status().problems[0]).toContain("another checksum")

    primary.damaging = false
    clock.advance(2_000)
    await archive.settled()
    expect(
      (await archive.manifest("2026-12-28"))?.files[0]?.copies.primary
    ).toBe(true)
    expect(primary.puts.get(NAME)).toBe(2)
    await archive.stop()
  })

  it("takes a file that was damaged on this machine from the store that has it whole", async () => {
    const { open, hour, primary, second, dir, clock } = setup()
    second.down = true
    const archive = await open()
    archive.add(hour())
    await archive.settled()
    const whole = await primary.read(NAME)
    expect(whole).not.toBeNull()
    writeFileSync(join(dir, NAME), "")
    second.down = false
    clock.advance(300_000)
    await archive.settled()
    expect(await second.read(NAME)).toEqual(whole)
    expect((await manifestIn(primary))?.files[0]?.copies).toEqual({
      primary: true,
      second: true,
    })
    expect(archive.status().problems).toEqual([])
    expect(existsSync(join(dir, NAME))).toBe(false)
    await archive.stop()
  })

  it("copies later hours and their lists while one file cannot be copied", async () => {
    const { open, hour, primary, second, dir, clock } = setup()
    primary.down = second.down = true
    const archive = await open()
    archive.add(hour())
    archive.add(hour("SPOT", "2026-12-29T03"))
    await archive.settled()
    // A power cut can leave this: the right name, and not what the list says.
    writeFileSync(join(dir, NAME), "")
    primary.down = second.down = false
    for (let i = 0; i < 6; i++) {
      clock.advance(300_000)
      await archive.settled()
    }

    const later = fileName("SPOT", "2026-12-29T03")
    for (const store of [primary, second]) {
      expect(await store.read(later)).not.toBeNull()
      expect((await manifestIn(store, "2026-12-29"))?.files[0]?.copies).toEqual(
        { primary: true, second: true }
      )
      expect((await manifestIn(store))?.files[0]?.copies).toEqual({
        primary: false,
        second: false,
      })
    }
    expect(existsSync(join(dir, later))).toBe(false)
    expect(archive.status().waiting).toEqual({ primary: 1, second: 1 })
    expect(archive.status().problems[0]).toContain("another checksum")

    // Only one try each time: a store that is down is not asked for every file.
    archive.add(hour("SPOT", "2026-12-29T04"))
    await archive.settled()
    primary.down = true
    const before = primary.refusals
    clock.advance(300_000)
    await archive.settled()
    expect(primary.refusals - before).toBe(1)
    await archive.stop()
  })

  it("waits longer after every failure, up to five minutes, with some spread", async () => {
    const root = setup()
    const waits: number[] = []
    root.primary.down = true
    const random = [0, 0.5, 1]
    const archive = await Archive.open({
      dir: root.dir,
      primary: root.primary,
      second: null,
      clock: root.clock,
      random: () => random[waits.length % 3] ?? 1,
      log: (_, message) => {
        const seconds = /again in (\d+) seconds/.exec(message)?.[1]
        if (seconds !== undefined) waits.push(Number(seconds))
      },
    })
    archive.add(root.hour())
    for (let i = 0; i < 12; i++) {
      await archive.settled()
      root.clock.advance(300_000)
    }
    await archive.settled()
    // 2, 4, 8 ... seconds, each cut by up to half, never more than five minutes.
    expect(waits.slice(0, 6)).toEqual([1, 3, 8, 8, 24, 64])
    expect(Math.max(...waits)).toBe(300)
    expect(waits.length).toBeGreaterThanOrEqual(12)
    await archive.stop()
  })

  it("goes on with one store while the other is down", async () => {
    const { open, hour, primary, second } = setup()
    primary.down = true
    const archive = await open()
    archive.add(hour("KXBTCD"))
    archive.add(hour("SPOT"))
    await archive.settled()
    expect(await second.list("recordings/")).toEqual([
      fileName("KXBTCD", HOUR_NAME),
      fileName("SPOT", HOUR_NAME),
      manifestName("2026-12-28"),
    ])
    expect(archive.status().waiting).toEqual({ primary: 2, second: 0 })
    await archive.stop()
  })

  it("picks up where an earlier process stopped", async () => {
    const { open, hour, primary, second, dir } = setup()
    primary.down = second.down = true
    const first = await open()
    first.add(hour())
    await first.settled()
    await first.stop()
    expect(existsSync(join(dir, NAME))).toBe(true)

    primary.down = second.down = false
    const next = await open()
    await next.settled()
    expect(await primary.checksum(NAME)).toBe(await second.checksum(NAME))
    expect((await manifestIn(second))?.files[0]?.copies).toEqual({
      primary: true,
      second: true,
    })
    expect(existsSync(join(dir, NAME))).toBe(false)
    await next.stop()
  })

  it("restores the list of a day that a power cut left empty, and copies what still waits", async () => {
    const { open, hour, primary, second, dir, logs } = setup()
    const first = await open()
    first.add(hour("KXBTC15M"))
    await first.settled()
    // The next hour is compressed while both stores are down.
    primary.down = second.down = true
    first.add(hour())
    await first.settled()
    await first.stop()
    const local = join(dir, manifestName("2026-12-28"))
    const before = parseManifest(readFileSync(local))
    expect(before.files).toHaveLength(2)
    writeFileSync(local, "")

    primary.down = second.down = false
    const next = await open()
    await next.settled()
    const after = await manifestIn(primary)
    const names = (all: typeof before.files) =>
      all.map(({ name, sha256, stats }) => ({ name, sha256, stats }))
    expect(names(after?.files ?? [])).toEqual(names(before.files))
    expect(after?.files.map(({ copies }) => copies)).toEqual([
      { primary: true, second: true },
      { primary: true, second: true },
    ])
    expect(await primary.read(NAME)).not.toBeNull()
    expect(await second.read(NAME)).not.toBeNull()
    expect(existsSync(join(dir, NAME))).toBe(false)
    expect(logs.some(({ message }) => message.includes("2026-12-28"))).toBe(
      true
    )
  })

  it("clears away half-written files of a process that died", async () => {
    const { open, dir } = setup()
    const folder = join(dir, "recordings/2026-12-28")
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, "2026-12-28T15.KXBTCD.ndjson.gz.tmp"), "half")
    const archive = await open()
    expect(readdirSync(folder)).toEqual([])
    await archive.stop()
  })

  it("takes a file from the other store when this machine no longer has it", async () => {
    const { open, hour, primary, second, dir } = setup()
    second.down = true
    const first = await open()
    first.add(hour())
    await first.settled()
    await first.stop()
    // The disk of this machine was replaced. The manifest came back, the file did not.
    rmSync(join(dir, NAME))

    second.down = false
    const next = await open()
    await next.settled()
    expect(await second.checksum(NAME)).toBe(await primary.checksum(NAME))
    expect((await next.manifest("2026-12-28"))?.files[0]?.copies.second).toBe(
      true
    )
    await next.stop()
  })

  it("says so when a file is in no store and not here either", async () => {
    const { open, hour, primary, dir } = setup()
    primary.down = true
    const first = await open(false)
    first.add(hour())
    await first.settled()
    await first.stop()
    rmSync(join(dir, NAME))

    primary.down = false
    const next = await open(false)
    await next.settled()
    expect(next.status().problems[0]).toContain(
      "is no longer on this machine and in no other store"
    )
    await next.stop()
  })

  it("works with one copy when the owner chose none for the second", async () => {
    const { open, hour, primary, second, dir } = setup()
    const archive = await open(false)
    archive.add(hour())
    await archive.settled()
    expect(await primary.read(NAME)).not.toBeNull()
    expect(await second.list("")).toEqual([])
    expect(existsSync(join(dir, NAME))).toBe(false)
    expect(archive.status().waiting).toEqual({ primary: 0, second: 0 })
    expect(archive.held).toBe(0)
    await archive.stop()
  })

  it("tries again later when an hour cannot be compressed", async () => {
    const { open, hour, primary, clock, wal } = setup()
    const archive = await open()
    const closed = hour()
    renameSync(closed.path, join(wal, "away"))
    archive.add(closed)
    await archive.settled()
    expect(archive.status()).toMatchObject({ unpacked: 1 })
    expect(archive.status().problems[0]).toContain("cannot be compressed")

    renameSync(join(wal, "away"), closed.path)
    clock.advance(30_000)
    await archive.settled()
    expect(await primary.read(NAME)).not.toBeNull()
    expect(archive.status()).toMatchObject({ unpacked: 0, problems: [] })
    await archive.stop()
  })

  it("copies what the nightly check fetched like an hour, sealed with its day", async () => {
    const { open, primary, second, dir } = setup()
    const archive = await open()
    const name = nightlyName("2026-12-28", "KXBTCD.markets.json.gz")
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), "official results")
    await archive.addFile(name)
    await archive.settled()
    expect(await second.read(name)).toEqual(await primary.read(name))
    expect((await manifestIn(primary))?.files).toEqual([
      {
        name,
        kind: "nightly",
        bytes: 16,
        sha256: sha256(new TextEncoder().encode("official results")),
        sealedUntil: "2027-01-26T00:00:00.000Z",
        copies: { primary: true, second: true },
      },
    ])
    expect(existsSync(join(dir, name))).toBe(false)
    expect(() => archive.addFile("somewhere/else.txt")).toThrow(
      "not a stored name"
    )
    await archive.stop()
  })

  it("keeps the files of a day in order of time in the manifest", async () => {
    const { open, hour, primary } = setup()
    const archive = await open()
    archive.add(hour("SPOT", "2026-12-28T16"))
    archive.add(hour("SPOT", "2026-12-28T03"))
    archive.add(hour("KXBTCD", "2026-12-28T16"))
    await archive.settled()
    expect((await manifestIn(primary))?.files.map(({ name }) => name)).toEqual([
      fileName("SPOT", "2026-12-28T03"),
      fileName("KXBTCD", "2026-12-28T16"),
      fileName("SPOT", "2026-12-28T16"),
    ])
    await archive.stop()
  })

  it("drops old manifests from this machine and keeps the ones with work left", async () => {
    const { open, hour, primary, second, dir } = setup()
    const archive = await open()
    archive.add(hour("KXBTCD", "2026-10-01T10"))
    await archive.settled()
    second.down = true
    archive.add(hour("KXBTCD", "2026-10-02T10"))
    await archive.settled()

    expect(await archive.firstDay()).toBe("2026-10-01")
    await archive.prune(NOW)
    expect(readdirSync(join(dir, "recordings"))).toEqual(["2026-10-02"])
    expect(await primary.read(manifestName("2026-10-01"))).not.toBeNull()
    await archive.prune(hourStart("2026-10-02T10") + 44 * DAY)
    expect(readdirSync(join(dir, "recordings"))).toEqual(["2026-10-02"])
    await archive.stop()
  })

  it("starts nothing new once it was told to stop", async () => {
    const { open, hour, primary, clock } = setup()
    primary.down = true
    const archive = await open(false)
    archive.add(hour())
    await archive.settled()
    await archive.stop()
    primary.down = false
    clock.advance(600_000)
    await archive.settled()
    expect(await primary.list("")).toEqual([])
  })
})
