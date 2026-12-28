import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { gzipSync } from "node:zlib"

import { afterEach, describe, expect, it } from "vitest"

import {
  DAY,
  fileName,
  HOUR,
  hourStart,
  manifestName,
  nightlyName,
  REPORT,
  writeLine,
} from "./format"
import type { Line } from "./format"
import {
  linesOf,
  readHour,
  readManifest,
  readStored,
  SealedError,
} from "./reader"
import { bookAt } from "./replay"
import { ForbiddenSourceError } from "./sources"
import { all, cleanFolders, only } from "./testing/files"
import { recording } from "./testing/stored"
import type { Recording } from "./testing/stored"

afterEach(cleanFolders)

const HOUR_15 = "2027-01-05T15"
const HOUR_16 = "2027-01-05T16"
const T = hourStart(HOUR_15)
const NAME = fileName("KXBTC15M", HOUR_15)
const A = "KXBTC15M-27JAN051515-15"
/** The first moment at which the hour may be read. */
const OPEN_AT = T + HOUR + 28 * DAY
const REASON = "Checking a damaged file after the disk fault of 5 January."

const snapshot = (seenTs: number, yes: string[][]): Line => ({
  t: "snapshot",
  ts: seenTs - 2,
  seenTs,
  sentTs: seenTs - 1,
  seq: 1,
  msg: { market_ticker: A, yes_dollars_fp: yes, no_dollars_fp: [] },
  src: "kalshi",
})

async function stored(): Promise<Recording> {
  const test = await recording(["KXBTC15M", "SPOT"], HOUR_15)
  await test.record(
    [
      ["KXBTC15M", snapshot(T + 1_000, [["0.4000", "10.00"]])],
      [
        "SPOT",
        {
          t: "spot",
          ts: T + 990,
          seenTs: T + 1_000,
          venue: "kraken",
          coin: "BTC",
          bid: 64_000,
          ask: 64_001,
          last: null,
        },
      ],
      // Found in the next hour: the connection was lost ten minutes before this hour ended.
      [
        "KXBTC15M",
        {
          t: "gap",
          ts: null,
          seenTs: T + HOUR + 5_000,
          id: "late",
          cause: "lost connection",
          fromTs: T + 50 * 60_000,
        },
      ],
      [
        "KXBTC15M",
        {
          t: "gap",
          ts: null,
          seenTs: T + HOUR + 9_000,
          id: "own",
          cause: "sequence gap",
          fromTs: T + HOUR + 8_000,
        },
      ],
    ],
    "2027-01-05T17"
  )
  return test
}

describe("the seal on the newest four weeks", () => {
  it("refuses a sealed file and says until when, and what the rule is", async () => {
    const { primary } = await stored()
    const read = readStored(primary, NAME, { now: OPEN_AT - 1 })
    await expect(read).rejects.toThrow(SealedError)
    await expect(read).rejects.toThrow(
      `${NAME} is sealed until 2027-02-02T16:00:00.000Z. A file is sealed until 28 days after its hour ended. Do not read, plot or summarise a sealed file. The reader refuses one unless it is given a written reason, and logs that reason. To read it anyway, pass unseal with a reason of at least 20 characters.`
    )
    await expect(
      readHour(primary, "KXBTC15M", HOUR_15, { now: T + HOUR })
    ).rejects.toThrow(SealedError)
  })

  it("opens the file by itself once the four weeks are over", async () => {
    const { primary } = await stored()
    const logs: string[] = []
    const hour = await readHour(primary, "KXBTC15M", HOUR_15, {
      now: OPEN_AT,
      log: (_, message) => logs.push(message),
    })
    const lines = await all(hour.lines())
    expect(lines.map(({ t }) => t)).toEqual(["header", "snapshot", "end"])
    expect(lines[0]).toMatchObject({
      format: 1,
      stream: "KXBTC15M",
      hour: HOUR_15,
      recorder: "0.1.0",
      sealedUntilTs: OPEN_AT,
    })
    // Nothing was unsealed, so nothing is noted.
    expect(logs).toEqual([])
    expect(await primary.list("recordings/unsealed/")).toEqual([])
  })

  it.each([undefined, "", "because", "   too short       "])(
    "does not take %j for a reason",
    async (reason) => {
      const { primary } = await stored()
      await expect(
        readStored(primary, NAME, {
          now: T + HOUR,
          unseal: reason === undefined ? undefined : { reason },
        })
      ).rejects.toThrow(SealedError)
      expect(await primary.list("recordings/unsealed/")).toEqual([])
    }
  )

  it("opens a sealed file for a written reason, which is logged and kept in the store", async () => {
    const { primary } = await stored()
    const logs: string[] = []
    const now = T + 3 * HOUR
    const { body, entry } = await readStored(primary, NAME, {
      now,
      unseal: { reason: REASON, who: "the owner" },
      log: (level, message) => logs.push(`${level}: ${message}`),
    })
    expect(entry.name).toBe(NAME)
    expect(only(await all(linesOf(body)), "snapshot")).toHaveLength(1)
    expect(logs).toEqual([
      `warn: The sealed file ${NAME} was opened by the owner. Reason: ${REASON}`,
    ])
    const [note] = await primary.list("recordings/unsealed/")
    expect(note).toBe(
      `recordings/unsealed/${now}-2027-01-05T15.KXBTC15M.ndjson.gz.json`
    )
    const kept = await primary.read(note ?? "")
    expect(JSON.parse(new TextDecoder().decode(kept ?? undefined))).toEqual({
      ts: now,
      name: NAME,
      reason: REASON,
      who: "the owner",
    })
  })

  it("notes the reason before it reads, so that no look goes unrecorded", async () => {
    const { primary } = await stored()
    await primary.remove([NAME])
    await expect(
      readStored(primary, NAME, { now: T + HOUR, unseal: { reason: REASON } })
    ).rejects.toThrow("is not in the primary store")
    expect(await primary.list("recordings/unsealed/")).toHaveLength(1)
  })

  it("seals what the nightly check fetched as well, but never the manifest or the report", async () => {
    const test = await stored()
    const day = "2027-01-05"
    const put = async (file: string): Promise<string> => {
      const name = nightlyName(day, file)
      mkdirSync(dirname(join(test.spool, name)), { recursive: true })
      writeFileSync(join(test.spool, name), `{"file":"${file}"}`)
      await test.archive.addFile(name)
      return name
    }
    const candles = await put("KXBTC15M.candles.ndjson.gz")
    const report = await put(REPORT)
    await test.archive.settled()
    const now = T + 2 * DAY

    await expect(readStored(test.primary, candles, { now })).rejects.toThrow(
      "is sealed until 2027-02-03T00:00:00.000Z"
    )
    expect((await readStored(test.primary, report, { now })).entry.kind).toBe(
      "nightly"
    )
    const manifest = await readManifest(test.primary, day)
    expect(manifest?.seal).toEqual({
      days: 28,
      rule: "A file is sealed until 28 days after its hour ended. Do not read, plot or summarise a sealed file. The reader refuses one unless it is given a written reason, and logs that reason.",
    })
    const sealed = Object.fromEntries(
      (manifest?.files ?? []).map((file) => [file.name, file.sealedUntil])
    )
    expect(sealed).toMatchObject({
      [NAME]: "2027-02-02T16:00:00.000Z",
      [candles]: "2027-02-03T00:00:00.000Z",
      [report]: "1970-01-01T00:00:00.000Z",
    })
    expect(await readManifest(test.primary, "2027-01-09")).toBeNull()
  })
})

describe("reading a stored file", () => {
  it("refuses a name the recorder did not make", async () => {
    const { primary } = await stored()
    await expect(
      readStored(primary, "recordings/../secrets.txt", { now: OPEN_AT })
    ).rejects.toThrow("is not a file the recorder stored")
    await expect(
      readStored(primary, manifestName("2027-01-05").replace("05", "5"), {
        now: OPEN_AT,
      })
    ).rejects.toThrow("is not a file the recorder stored")
  })

  it("says so when the file is not there", async () => {
    const { primary } = await stored()
    await expect(
      readHour(primary, "KXBTC15M", "2027-01-05T03", { now: OPEN_AT })
    ).rejects.toThrow(
      "recordings/2027-01-05/2027-01-05T03.KXBTC15M.ndjson.gz is not in the primary store. Look at the day's manifest for what was stored."
    )
  })

  it("refuses a file whose checksum is not the one in the manifest, and points at the other copy", async () => {
    const { primary, second } = await stored()
    const damaged = gzipSync(
      writeLine({ t: "end", ts: null, seenTs: 1, lines: 0 })
    )
    await primary.put(NAME, damaged)
    await expect(readStored(primary, NAME, { now: OPEN_AT })).rejects.toThrow(
      `${NAME} in the primary store is damaged: its checksum is not the one in the manifest. Read the other copy.`
    )
    expect((await readStored(second, NAME, { now: OPEN_AT })).entry.name).toBe(
      NAME
    )
  })

  it("hands out the gaps that were only found in the next hour and reach back into this one", async () => {
    const { primary } = await stored()
    const hour = await readHour(primary, "KXBTC15M", HOUR_15, { now: OPEN_AT })
    expect(hour.laterDoubts).toEqual([
      expect.objectContaining({ id: "late", fromTs: T + 50 * 60_000 }),
    ])
    // With them, a book of this hour is not claimed for the time in doubt.
    const at = (seenTs: number) =>
      bookAt(hour.lines(), A, seenTs, hour.laterDoubts)
    expect(await at(T + 49 * 60_000)).not.toBeNull()
    expect(await at(T + 51 * 60_000)).toBeNull()

    const next = await readHour(primary, "KXBTC15M", HOUR_16, {
      now: OPEN_AT + HOUR,
    })
    expect(next.laterDoubts).toEqual([])
    expect(next.entry.stats?.gaps.map(({ id }) => id)).toEqual(["late", "own"])
  })

  it("never hands out a price from an exchange this project may not use", async () => {
    const line: Line = {
      t: "spot",
      ts: 1,
      seenTs: 2,
      venue: "coinbase",
      coin: "BTC",
      bid: 1,
      ask: 2,
      last: null,
    }
    await expect(all(linesOf(gzipSync(writeLine(line))))).rejects.toThrow(
      ForbiddenSourceError
    )
    const allowed = gzipSync(writeLine({ ...line, venue: "bitstamp" }))
    expect(await all(linesOf(allowed))).toHaveLength(1)
  })

  it("reads a file whose last line has no line break, and lines split across chunks", async () => {
    const lines: Line[] = Array.from({ length: 5_000 }, (_, i) => ({
      t: "unfollow",
      ts: null,
      seenTs: i,
      ticker: `KXBTC15M-${"é".repeat(i % 7)}${i}`,
    }))
    const text = lines.map(writeLine).join("").trimEnd()
    expect(await all(linesOf(gzipSync(text)))).toEqual(lines)
  })
})
