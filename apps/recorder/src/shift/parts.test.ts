import { gzipSync } from "node:zlib"

import { describe, expect, it } from "vitest"

import { packPart, parsePartName, partName, shiftId, unpackPart } from "./parts"
import type { PartName } from "./parts"

const HOUR = "2026-12-28T15"
const SHIFT = "20261228T150502123Zk3f9"
const META = {
  shift: SHIFT,
  stream: "KXBTC15M",
  hour: HOUR,
  n: 7,
  fromTs: 1_000,
  toTs: 16_000,
  startedTs: 500,
  provenTs: 15_900,
  last: false,
}
const LINES = ['{"t":"delta","seenTs":2000}', '{"t":"trade","seenTs":3000}']

describe("the name of a part", () => {
  it("says the stream, the day, the hour, the shift and its number", () => {
    const name = partName("KXBTC15M", HOUR, SHIFT, 7)
    expect(name).toBe(
      `recordings/parts/KXBTC15M/2026-12-28/${HOUR}/${SHIFT}-0007.ndjson.gz`
    )
    expect(parsePartName(name)).toEqual({
      name,
      stream: "KXBTC15M",
      hour: HOUR,
      shift: SHIFT,
      n: 7,
    })
  })

  it("is not taken for anything else in the store", () => {
    for (const name of [
      `recordings/2026-12-28/${HOUR}.KXBTC15M.ndjson.gz`,
      "recordings/2026-12-28/manifest.json",
      `recordings/parts/KXBTC15M/2026-12-27/${HOUR}/${SHIFT}-0007.ndjson.gz`,
      `recordings/parts/KXBTC15M/2026-12-28/${HOUR}/${SHIFT}-0007.ndjson.gz.tmp`,
      `recordings/parts/KXBTC15M/2026-12-28/${HOUR}/${SHIFT}.ndjson.gz`,
      "recordings/shifts/nightly.json",
    ])
      expect(parsePartName(name), name).toBeNull()
    expect(() => partName("kx btc", HOUR, SHIFT, 1)).toThrow("not a stream")
    expect(() => partName("KXBTC15M", "today", SHIFT, 1)).toThrow("not an hour")
    expect(() => partName("KXBTC15M", HOUR, "a/b", 1)).toThrow("not a shift")
  })

  it("sorts shifts by when they began", () => {
    const early = shiftId(Date.parse("2026-12-28T15:05:02.123Z"), () => 0.99)
    const late = shiftId(Date.parse("2026-12-28T15:05:02.124Z"), () => 0)
    expect(early).toBe("20261228T150502123Zzn1f")
    expect(early < late).toBe(true)
    expect(late).toMatch(/^20261228T150502124Z0000$/)
  })
})

describe("a stored part", () => {
  const name = parsePartName(partName("KXBTC15M", HOUR, SHIFT, 7)) as PartName

  it("comes back as it was written", () => {
    const part = unpackPart(packPart(META, LINES), name)
    expect(part?.lines).toEqual(LINES)
    expect(part?.meta).toEqual({ t: "part", format: 1, ...META, lines: 2 })
    expect(unpackPart(packPart(META, []), name)?.lines).toEqual([])
  })

  it("is the same bytes every time", () => {
    expect(packPart(META, LINES)).toEqual(packPart(META, LINES))
  })

  it("counts for nothing when it is damaged, cut short or not what its name says", () => {
    const whole = packPart(META, LINES)
    // Cut off in transit.
    expect(unpackPart(whole.slice(0, whole.length - 9), name)).toBeNull()
    expect(unpackPart(new Uint8Array(), name)).toBeNull()
    // Bytes that are no archive at all.
    expect(unpackPart(new TextEncoder().encode("hello"), name)).toBeNull()
    // A line is missing: the first line counts the others.
    const text = [
      JSON.stringify({ t: "part", format: 1, ...META, lines: 2 }),
      LINES[0],
      "",
    ].join("\n")
    expect(unpackPart(new Uint8Array(gzipSync(text)), name)).toBeNull()
    // Written without its last line break.
    const open = [
      JSON.stringify({ t: "part", format: 1, ...META, lines: 2 }),
      ...LINES,
    ].join("\n")
    expect(unpackPart(new Uint8Array(gzipSync(open)), name)).toBeNull()
    // A format this packer does not know.
    const newer = [
      JSON.stringify({ t: "part", format: 2, ...META, lines: 2 }),
      ...LINES,
      "",
    ].join("\n")
    expect(unpackPart(new Uint8Array(gzipSync(newer)), name)).toBeNull()
    // Stored under another shift's name, or another number.
    expect(unpackPart(whole, { ...name, shift: "other" })).toBeNull()
    expect(unpackPart(whole, { ...name, n: 8 })).toBeNull()
    expect(unpackPart(whole, { ...name, hour: "2026-12-28T16" })).toBeNull()
    expect(unpackPart(whole)?.lines).toEqual(LINES)
  })
})
