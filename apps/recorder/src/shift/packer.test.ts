import { memoryStore } from "@ktrader/db/blob"
import type { DocumentStore } from "@ktrader/db/blob"
import { describe, expect, it } from "vitest"

import { parseManifest } from "../archive"
import type { Manifest } from "../archive"
import {
  DAY,
  dayOf,
  fileName,
  HOUR,
  hourOf,
  hourStart,
  manifestName,
  MINUTE,
} from "../format"
import type { Line } from "../format"
import { hourCounter } from "../pack"
import { readHour, readManifest, SealedError } from "../reader"
import { bookAt, replayBooks } from "../replay"
import { documentFiles, sha256 } from "../stores"
import {
  FIRST_DAY,
  PACK_AFTER,
  packHours,
  packLines,
  readPacked,
} from "./packer"
import type { PackOptions, PackReport } from "./packer"
import { packPart, partName, PARTS, SHIFTS, statusName } from "./parts"
import {
  brief,
  delta,
  follow,
  gap,
  resume,
  snapshot,
  trade,
} from "./testing/lines"
import { breakable, namesIn, putParts } from "./testing/parts"
import type { Breakable, HandShift } from "./testing/parts"

const FAMILY = "KXBTC15M"
const NOON = "2027-01-05T12"
const ONE = "2027-01-05T13"
const T = hourStart(NOON)
const K = `${FAMILY}-27JAN051215-15`
const A = "20270105T120100000Zaaaa"
const B = "20270105T120800000Zbbbb"
const WHY = "A test of the packer reads the hour it has just packed."
const unseal = { reason: WHY, who: "packer test" }

const book = (seenTs: number, qty: string, seq = 1): string =>
  snapshot(seenTs, K, [["0.4800", qty]], [["0.5200", "5.00"]], seq)
const more = (seenTs: number, change: string, seq: number): string =>
  delta(seenTs, K, "yes", "0.4800", change, seq)

/** A shift that began in the hour and recorded one market. */
const shift = (
  id: string,
  startedTs: number,
  qty: string,
  rest: string[],
  cuts: number[],
  ended = true
): HandShift => ({
  id,
  startedTs,
  lines: [
    gap(startedTs, "restart-first", "restart", null),
    follow(startedTs + 40, K),
    book(startedTs + 50, qty),
    resume(startedTs + 300, "restart-first"),
    ...rest,
  ],
  cuts,
  ended,
})

/** Two shifts that overlap by two minutes. */
const FIRST = shift(
  A,
  T + MINUTE,
  "10.00",
  [more(T + 2 * MINUTE, "5.00", 2), trade(T + 3 * MINUTE, K, "t1")],
  [T + 4 * MINUTE, T + 10 * MINUTE]
)
const SECOND = shift(
  B,
  T + 8 * MINUTE,
  "15.00",
  [trade(T + 9 * MINUTE, K, "t2"), more(T + 12 * MINUTE, "4.00", 2)],
  [T + 11 * MINUTE, T + 19 * MINUTE]
)

interface Setup {
  primary: Breakable
  second: Breakable
  pack: (more?: Partial<PackOptions>) => Promise<PackReport>
  now: number
}

async function setup(shifts: HandShift[] = [FIRST, SECOND]): Promise<Setup> {
  const primary = breakable()
  const second = breakable()
  for (const one of shifts) await putParts(primary, FAMILY, one)
  const made: Setup = {
    primary,
    second,
    now: T + HOUR + 10 * MINUTE,
    pack: (more = {}) =>
      packHours({
        primary,
        second,
        now: () => made.now,
        log: () => undefined,
        deadline: Infinity,
        ...more,
      }),
  }
  return made
}

const manifestIn = async (
  store: DocumentStore,
  hour = NOON
): Promise<Manifest> => {
  const found = await store.read(manifestName(dayOf(hour)))
  if (!found) throw new Error("no manifest")
  return parseManifest(found.body)
}

const parts = (store: DocumentStore): Promise<string[]> =>
  namesIn(store, `${PARTS}/`)

async function linesIn(store: DocumentStore, hour = NOON): Promise<Line[]> {
  const read = await readHour(documentFiles(store), FAMILY, hour, {
    now: T,
    unseal,
  })
  const lines: Line[] = []
  for await (const line of read.lines()) lines.push(line)
  return lines
}

describe("packing an hour from the parts of its shifts", () => {
  it("stores the hour under the recorder's own name, in both stores, and only then deletes the parts", async () => {
    const { primary, second, pack } = await setup()
    expect(await parts(primary)).toHaveLength(4)
    const report = await pack()
    expect(report).toEqual({
      hasSecondCopy: true,
      packed: [
        {
          stream: FAMILY,
          hour: NOON,
          shifts: 2,
          lines: 12,
          bytes: expect.any(Number) as number,
          gaps: 2,
          copies: { primary: true, second: true },
        },
      ],
      removedParts: 4,
      lateParts: 0,
      badParts: 0,
      waiting: [],
      problems: [],
    })
    expect(await parts(primary)).toEqual([])

    const name = fileName(FAMILY, NOON)
    const [mine, theirs] = await Promise.all([
      primary.read(name),
      second.read(name),
    ])
    expect(mine?.body).toEqual(theirs?.body)
    for (const store of [primary, second]) {
      const [entry] = (await manifestIn(store)).files
      expect(entry).toMatchObject({
        name,
        kind: "hour",
        stream: FAMILY,
        hour: NOON,
        bytes: mine?.body.length,
        sha256: sha256(mine?.body ?? new Uint8Array()),
        copies: { primary: true, second: true },
      })
      expect(entry?.stats?.ended).toBe(true)
      expect(entry?.stats?.markets).toEqual([K])
    }
    // The parts went after the last copy was read back, not before.
    const lastWrite = primary.written.lastIndexOf(manifestName(dayOf(NOON)))
    expect(lastWrite).toBeGreaterThan(-1)
    expect(second.written).toContain(name)
    expect(primary.removed).toHaveLength(4)
  })

  it("gives a file that the recorder's reader, replay and counter take as their own", async () => {
    const { primary, second, pack } = await setup()
    await pack()
    for (const store of [primary, second]) {
      const lines = await linesIn(store)
      expect(
        brief(
          lines.map((line) => JSON.stringify(line)),
          T
        )
      ).toEqual([
        "0 gap all restart from unknown",
        "60040 follow " + K,
        "60050 book " + K + " kalshi",
        "60300 resume",
        "120000 change " + K + " 5.00",
        "180000 trade t1",
        "540000 trade t2",
        "600001 book " + K + " handover " + B,
        "720000 change " + K + " 4.00",
        "1140001 gap all restart from 1140000",
      ])
      const replay = replayBooks()
      for (const line of lines) replay.apply(line)
      // After the last gap nobody knows the book.
      expect(replay.book(K)).toBeNull()
      const at = async (ts: number): Promise<number | null> =>
        (await bookAt(lines, K, ts))?.bids[0]?.qty ?? null
      expect(await at(T + 30_000)).toBeNull()
      expect(await at(T + 5 * MINUTE)).toBe(1_500)
      expect(await at(T + 15 * MINUTE)).toBe(1_900)
      expect(await at(T + 30 * MINUTE)).toBeNull()

      const counter = hourCounter(NOON)
      for (const line of lines) counter.add(JSON.stringify(line))
      const [entry] = (await manifestIn(store)).files
      expect(entry?.stats).toEqual(counter.done())
    }
    // Sealed like every hour: the reader wants a written reason.
    await expect(
      readHour(documentFiles(primary), FAMILY, NOON, { now: T })
    ).rejects.toThrow(SealedError)
    // A part is not a file the reader opens at all.
    const [part] = await putParts(primary, FAMILY, FIRST)
    await expect(
      readHour(documentFiles(primary), part ?? "", NOON, { now: T, unseal })
    ).rejects.toThrow()
  })

  it("waits until every shift of the hour has ended", async () => {
    const made = await setup()
    made.now = T + HOUR + PACK_AFTER - 1
    const early = await made.pack()
    expect(early.packed).toEqual([])
    expect(early.waiting).toEqual([`${FAMILY} ${NOON}`])
    expect(await parts(made.primary)).toHaveLength(4)
    expect(made.primary.removed).toEqual([])
    made.now = T + HOUR + PACK_AFTER
    expect((await made.pack()).packed).toHaveLength(1)
  })

  it("changes nothing when it runs again", async () => {
    const { primary, second, pack } = await setup()
    await pack()
    const before = await primary.read(fileName(FAMILY, NOON))
    const wrote = [primary.written.length, second.written.length]
    const again = await pack()
    expect(again.packed).toEqual([])
    expect(again.problems).toEqual([])
    expect([primary.written.length, second.written.length]).toEqual(wrote)
    expect(await primary.read(fileName(FAMILY, NOON))).toEqual(before)
  })

  it("gives the same files when two packers run at once", async () => {
    const { primary, second, pack } = await setup()
    const alone = await setup()
    await alone.pack()
    const reports = await Promise.all([pack(), pack(), pack()])
    for (const report of reports) expect(report.problems).toEqual([])
    const name = fileName(FAMILY, NOON)
    const expected = (await alone.primary.read(name))?.body
    expect((await primary.read(name))?.body).toEqual(expected)
    expect((await second.read(name))?.body).toEqual(expected)
    expect(await parts(primary)).toEqual([])
    for (const store of [primary, second]) {
      const { files } = await manifestIn(store)
      expect(files.map((file) => file.name)).toEqual([name])
      expect(files[0]?.copies).toEqual({ primary: true, second: true })
    }
    // Only one of them created the file.
    expect(primary.written.filter((one) => one === name)).toHaveLength(1)
  })

  it("keeps every part while the second store cannot be reached, and finishes later", async () => {
    const { primary, second, pack } = await setup()
    second.down = true
    const report = await pack()
    expect(report.packed[0]?.copies).toEqual({ primary: true, second: false })
    expect(report.removedParts).toBe(0)
    expect(report.problems).toEqual([
      `The second copy of ${FAMILY} ${NOON} could not be written: the store cannot be reached. The parts are kept until it is.`,
      `${FAMILY} ${NOON} is packed, but not every copy read back right. Its parts are kept and the next run checks again.`,
    ])
    expect(await parts(primary)).toHaveLength(4)
    expect(primary.removed).toEqual([])
    expect((await manifestIn(primary)).files[0]?.copies).toEqual({
      primary: true,
      second: false,
    })
    const packed = (await primary.read(fileName(FAMILY, NOON)))?.body

    second.down = false
    const later = await pack()
    // The hour was not joined again: the file that was there was checked and copied.
    expect(later.packed[0]).toMatchObject({
      shifts: 0,
      copies: { primary: true, second: true },
    })
    expect(later.removedParts).toBe(4)
    expect(await parts(primary)).toEqual([])
    expect((await primary.read(fileName(FAMILY, NOON)))?.body).toEqual(packed)
    expect((await second.read(fileName(FAMILY, NOON)))?.body).toEqual(packed)
    for (const store of [primary, second])
      expect((await manifestIn(store)).files[0]?.copies).toEqual({
        primary: true,
        second: true,
      })
  })

  it("asks a second store that failed only once in a run, and keeps the parts of every hour", async () => {
    const made = await setup()
    await putParts(made.primary, "INDEX", {
      id: A,
      startedTs: T + MINUTE,
      lines: [],
      cuts: [T + 4 * MINUTE],
      provenTs: null,
    })
    let asked = 0
    const second: DocumentStore = {
      ...made.second,
      read() {
        asked += 1
        return Promise.reject(new Error("the store cannot be reached"))
      },
    }
    const report = await made.pack({ second })
    expect(asked).toBe(1)
    expect(report.packed.map(({ copies }) => copies.second)).toEqual([
      false,
      false,
    ])
    expect(report.removedParts).toBe(0)
    expect(
      report.problems.filter((problem) => /could not be written/.test(problem))
    ).toHaveLength(1)
    expect(await parts(made.primary)).toHaveLength(5)
    // The next run, with the store back, finishes both.
    const later = await made.pack()
    expect(later.packed.map(({ copies }) => copies.second)).toEqual([
      true,
      true,
    ])
    expect(await parts(made.primary)).toEqual([])
  })

  it("does not count a second copy that could not be entered in its store's list", async () => {
    const made = await setup()
    made.second.refuses = (name) => name === manifestName(dayOf(NOON))
    const report = await made.pack()
    expect(report.packed[0]?.copies).toEqual({ primary: true, second: false })
    expect(report.removedParts).toBe(0)
    expect(report.problems[0]).toBe(
      `The second copy of ${FAMILY} ${NOON} could not be listed in its store: the store refused the write. The parts are kept until it is.`
    )
    expect(await parts(made.primary)).toHaveLength(4)
    expect((await manifestIn(made.primary)).files[0]?.copies.second).toBe(false)
    made.second.refuses = () => false
    await made.pack()
    expect(await parts(made.primary)).toEqual([])
    for (const store of [made.primary, made.second])
      expect((await manifestIn(store)).files[0]?.copies).toEqual({
        primary: true,
        second: true,
      })
  })

  it("keeps every part when a copy does not read back as it was written", async () => {
    const name = fileName(FAMILY, NOON)
    for (const broken of ["primary", "second"] as const) {
      const made = await setup()
      made[broken].damages = (one) => one === name
      const report = await made.pack()
      expect(report.removedParts, broken).toBe(0)
      expect(report.packed[0]?.copies[broken], broken).toBe(false)
      expect(await parts(made.primary), broken).toHaveLength(4)
      expect(made.primary.removed, broken).toEqual([])
      expect(report.problems.at(-1), broken).toBe(
        `${FAMILY} ${NOON} is packed, but not every copy read back right. Its parts are kept and the next run checks again.`
      )
      made[broken].damages = () => false
      const later = await made.pack()
      expect(later.problems, broken).toEqual([])
      expect(await parts(made.primary), broken).toEqual([])
    }
  })

  it("keeps every part when the hour's file cannot be written at all", async () => {
    const { primary, pack } = await setup()
    primary.refuses = (name) => name === fileName(FAMILY, NOON)
    const report = await pack()
    expect(report.packed).toEqual([])
    expect(report.waiting).toEqual([`${FAMILY} ${NOON}`])
    expect(report.problems).toEqual([
      `${FAMILY} ${NOON} could not be packed: the store refused the write. Its parts are kept and the next run tries again.`,
    ])
    expect(await parts(primary)).toHaveLength(4)
    expect(primary.removed).toEqual([])
  })

  it("records with one copy when there is no second store, and says so", async () => {
    const { primary, pack } = await setup()
    const report = await pack({ second: null })
    expect(report.hasSecondCopy).toBe(false)
    expect(report.packed[0]?.copies).toEqual({ primary: true, second: false })
    expect(report.removedParts).toBe(4)
    expect(await parts(primary)).toEqual([])
    expect((await manifestIn(primary)).files[0]?.copies).toEqual({
      primary: true,
      second: false,
    })
  })

  it("leaves out a part that is damaged and everything the shift wrote after it", async () => {
    const { primary, pack } = await setup([
      shift(
        A,
        T + MINUTE,
        "10.00",
        [
          more(T + 2 * MINUTE, "5.00", 2),
          more(T + 5 * MINUTE, "1.00", 3),
          more(T + 8 * MINUTE, "1.00", 4),
        ],
        [T + 3 * MINUTE, T + 6 * MINUTE, T + 9 * MINUTE]
      ),
    ])
    // The second part was cut off on its way into the store.
    const name = partName(FAMILY, NOON, A, 2)
    const whole = (await primary.read(name))?.body ?? new Uint8Array()
    await primary.write(name, whole.slice(0, whole.length - 7))
    const report = await pack()
    expect(report.badParts).toBe(2)
    expect(report.removedParts).toBe(3)
    expect(
      brief(
        (await linesIn(primary)).map((line) => JSON.stringify(line)),
        T
      )
    ).toEqual([
      "0 gap all restart from unknown",
      "60040 follow " + K,
      "60050 book " + K + " kalshi",
      "60300 resume",
      "120000 change " + K + " 5.00",
      // What the shift knew ends with its last whole part.
      "180001 gap all restart from 180000",
    ])
  })

  it("deletes a part that arrives after its hour was packed, without reading it", async () => {
    const { primary, pack } = await setup()
    await pack()
    const before = await primary.read(fileName(FAMILY, NOON))
    await putParts(primary, FAMILY, {
      ...FIRST,
      id: "20270105T125900000Zlate",
      startedTs: T + 59 * MINUTE,
      cuts: [T + 59 * MINUTE + 30_000],
    })
    const report = await pack()
    expect(report).toMatchObject({ packed: [], lateParts: 1, removedParts: 0 })
    expect(await parts(primary)).toEqual([])
    expect(await primary.read(fileName(FAMILY, NOON))).toEqual(before)
  })

  it("starts no hour after its time is up", async () => {
    const made = await setup()
    const report = await made.pack({ deadline: made.now - 1 })
    expect(report.packed).toEqual([])
    expect(report.waiting).toEqual([`${FAMILY} ${NOON}`])
    expect(await parts(made.primary)).toHaveLength(4)
  })

  it("keeps what the day's manifest already holds", async () => {
    const { primary, pack } = await setup()
    const other = {
      name: fileName("INDEX", "2027-01-05T03"),
      kind: "hour" as const,
      stream: "INDEX",
      hour: "2027-01-05T03",
      bytes: 10,
      sha256: "abc",
      sealedUntil: new Date(0).toISOString(),
      copies: { primary: true, second: true },
    }
    await primary.write(
      manifestName(dayOf(NOON)),
      JSON.stringify({
        format: 1,
        day: dayOf(NOON),
        recorder: "0.1.0",
        seal: { days: 28, rule: "" },
        updatedTs: 1,
        files: [other],
      })
    )
    await pack()
    const { files, updatedTs } = await manifestIn(primary)
    expect(files.map(({ name }) => name)).toEqual([
      other.name,
      fileName(FAMILY, NOON),
    ])
    expect(files[0]).toEqual(other)
    expect(updatedTs).toBe(T + HOUR + 10 * MINUTE)
    expect(
      await readManifest(documentFiles(primary), dayOf(NOON))
    ).toMatchObject({ day: dayOf(NOON) })
  })
})

describe("packing hour after hour", () => {
  /** A shift that records through the turn of the hour, and one that begins after it. */
  const THROUGH: HandShift = {
    id: "20270105T125500000Zthru",
    startedTs: T + 55 * MINUTE,
    lines: [
      gap(T + 55 * MINUTE, "restart-first", "restart", null),
      follow(T + 55 * MINUTE + 40, K),
      book(T + 55 * MINUTE + 50, "10.00"),
      resume(T + 55 * MINUTE + 300, "restart-first"),
      trade(T + 59 * MINUTE, K, "t1"),
      // The top of the new hour, as the shift writes it.
      follow(T + HOUR, K),
      snapshot(T + HOUR, K, [["0.4800", "10.00"]], [], null, "checkpoint"),
      more(T + HOUR + MINUTE, "2.00", 2),
      trade(T + HOUR + 2 * MINUTE, K, "t2"),
    ],
    cuts: [T + 58 * MINUTE, T + HOUR + 5 * MINUTE],
  }
  const NEXT = shift(
    "20270105T130300000Znext",
    T + HOUR + 3 * MINUTE,
    "12.00",
    // It hears a trade of the hour before once more, as Kalshi sometimes sends it.
    [trade(T + HOUR + 3 * MINUTE + 400, K, "t1")],
    [T + HOUR + 14 * MINUTE]
  )

  it("carries the books and the markets over, and takes no trade twice", async () => {
    const made = await setup([THROUGH, NEXT])
    made.now = T + 2 * HOUR + 10 * MINUTE
    const report = await made.pack()
    expect(report.problems).toEqual([])
    expect(report.packed.map(({ hour, gaps }) => [hour, gaps])).toEqual([
      [NOON, 1],
      [ONE, 1],
    ])
    const first = (await linesIn(made.primary)).map((line) =>
      JSON.stringify(line)
    )
    const next = (await linesIn(made.primary, ONE)).map((line) =>
      JSON.stringify(line)
    )
    expect(brief(first, T)).toEqual([
      "0 gap all restart from unknown",
      "3300040 follow " + K,
      "3300050 book " + K + " kalshi",
      "3300300 resume",
      "3540000 trade t1",
    ])
    expect(brief(next, T + HOUR)).toEqual([
      "0 book " + K + " checkpoint",
      "60000 change " + K + " 2.00",
      "120000 trade t2",
      "300001 book " + K + " handover 20270105T130300000Znext",
      "840001 gap all restart from 840000",
    ])
    expect(
      (await bookAt(await linesIn(made.primary, ONE), K, T + HOUR))?.bids
    ).toEqual([{ price: 4_800, qty: 1_000 }])
    expect(await parts(made.primary)).toEqual([])
    // The first day anything was packed is noted once, for the nightly check.
    const noted = await made.primary.read(FIRST_DAY)
    expect(JSON.parse(new TextDecoder().decode(noted?.body))).toEqual({
      day: dayOf(NOON),
    })
  })

  it("does not pack an hour before the one it builds on", async () => {
    const made = await setup([THROUGH, NEXT])
    made.now = T + 2 * HOUR + 10 * MINUTE
    made.primary.refuses = (name) => name === fileName(FAMILY, NOON)
    const stuck = await made.pack()
    expect(stuck.packed).toEqual([])
    expect(stuck.waiting).toEqual([`${FAMILY} ${NOON}`, `${FAMILY} ${ONE}`])
    expect(await made.primary.read(fileName(FAMILY, ONE))).toBeNull()
    made.primary.refuses = () => false
    expect((await made.pack()).packed.map(({ hour }) => hour)).toEqual([
      NOON,
      ONE,
    ])
  })

  it("stops when the hour before cannot be read, instead of packing without it", async () => {
    const made = await setup([THROUGH, NEXT])
    made.now = T + HOUR + 10 * MINUTE
    expect((await made.pack()).packed.map(({ hour }) => hour)).toEqual([NOON])
    made.now = T + 2 * HOUR + 10 * MINUTE
    for (const store of [made.primary, made.second])
      store.damages = (name) => name === fileName(FAMILY, NOON)
    const report = await made.pack()
    expect(report.packed).toEqual([])
    expect(report.problems).toEqual([
      `${FAMILY} ${ONE} could not be packed: the hour before, ${NOON}, cannot be read from any store, or is damaged. Its parts are kept and the next run tries again.`,
    ])
    expect(await parts(made.primary)).not.toEqual([])
    // The second copy is as good as the first.
    made.second.damages = () => false
    expect((await made.pack()).packed.map(({ hour }) => hour)).toEqual([ONE])
  })

  it("starts anew, with a gap, after an hour nobody recorded", async () => {
    const made = await setup([FIRST])
    made.now = T + HOUR + 10 * MINUTE
    await made.pack()
    await putParts(made.primary, FAMILY, {
      ...shift(
        "20270105T140100000Zgone",
        T + 2 * HOUR + MINUTE,
        "9.00",
        [],
        [T + 2 * HOUR + 5 * MINUTE]
      ),
    })
    made.now = T + 3 * HOUR + 10 * MINUTE
    await made.pack()
    const lines = await linesIn(made.primary, "2027-01-05T14")
    expect(
      brief(
        lines.map((line) => JSON.stringify(line)),
        T + 2 * HOUR
      )
    ).toEqual([
      "0 gap all restart from unknown",
      "60040 follow " + K,
      "60050 book " + K + " kalshi",
      "60300 resume",
      "300001 gap all restart from 300000",
    ])
  })
})

describe("packing a busy hour", () => {
  it("packs more text than fits into one string or into the function's memory", async () => {
    // 600 MB of plain lines. Node's longest string has about 512 million characters.
    const primary = memoryStore()
    const [count, perPart] = [60_000, 1_000]
    const wide = "x".repeat(10_000)
    const startedTs = T + MINUTE
    const every = 40
    for (let n = 1; n <= count / perPart; n++) {
      const first = (n - 1) * perPart
      const lines = Array.from({ length: perPart }, (_, i) => {
        const seenTs = startedTs + (first + i + 1) * every
        // The next field of the message is what makes the line long.
        return trade(seenTs, K, `t${first + i}`).replace(
          '"count_fp"',
          `"note":"${wide}","count_fp"`
        )
      })
      const toTs = startedTs + (first + perPart) * every
      await primary.write(
        partName(FAMILY, NOON, A, n),
        packPart(
          {
            shift: A,
            stream: FAMILY,
            hour: NOON,
            n,
            fromTs: startedTs + first * every - (n === 1 ? 1 : 0),
            toTs,
            startedTs,
            provenTs: toTs,
            last: first + perPart === count,
          },
          lines
        )
      )
    }
    const report = await packHours({
      primary,
      second: null,
      now: () => T + HOUR + 10 * MINUTE,
      log: () => undefined,
      deadline: Infinity,
    })
    expect(report.problems).toEqual([])
    expect(report.waiting).toEqual([])
    const [entry] = (await manifestIn(primary)).files
    expect(entry?.stats).toMatchObject({
      ended: true,
      counts: { trade: count, header: 1, end: 1 },
    })
    expect(await parts(primary)).toEqual([])
  }, 240_000)
})

describe("what the packer tidies up", () => {
  it("deletes what the shifts wrote about themselves after a day", async () => {
    const primary = memoryStore()
    const now = T + DAY - 2 * MINUTE
    const old = statusName("20270104T110000000Zolds")
    const fresh = statusName("20270105T115900000Zfrsh")
    for (const name of [old, fresh, `${SHIFTS}/nightly.json`])
      await primary.write(name, "{}")
    await packHours({
      primary,
      second: null,
      now: () => now,
      log: () => undefined,
      deadline: Infinity,
    })
    expect(await namesIn(primary, `${SHIFTS}/`)).toEqual([
      fresh,
      `${SHIFTS}/nightly.json`,
    ])
  })
})

describe("a stored hour", () => {
  const lines = [
    `{"t":"header","ts":null,"seenTs":${T},"format":1,"stream":"${FAMILY}","hour":"${NOON}","recorder":"0.1.0","bookPrices":"yes","sealedUntilTs":0}`,
    trade(T + 5, K, "t1"),
    `{"t":"end","ts":null,"seenTs":${T + HOUR},"lines":2}`,
  ]
  const packed = async (some: readonly string[]): Promise<Uint8Array> =>
    (await packLines([some], NOON)).body
  const unpacked = async (
    body: Uint8Array,
    stream = FAMILY,
    hour = NOON
  ): Promise<string[] | null> => {
    const found: string[] = []
    const isWhole = await readPacked(body, stream, hour, (some) => {
      found.push(...some)
    })
    return isWhole ? found : null
  }

  it("is only taken as whole when it is one", async () => {
    const body = await packed(lines)
    expect(await unpacked(body)).toEqual(lines)
    expect(await unpacked(body, FAMILY, hourOf(T + HOUR))).toBeNull()
    expect(await unpacked(body, "KXETH15M")).toBeNull()
    expect(await unpacked(body.slice(0, body.length - 4))).toBeNull()
    expect(await unpacked(await packed(lines.slice(0, 2)))).toBeNull()
    expect(
      await unpacked(await packed([lines[0] ?? "", lines[2] ?? ""]))
    ).toBeNull()
    expect(await unpacked(await packed([]))).toBeNull()
  })

  it("is counted while it is packed", async () => {
    const pieces = [[], lines.slice(0, 1), [], lines.slice(1)]
    const { body, stats } = await packLines(pieces, NOON)
    expect(await unpacked(body)).toEqual(lines)
    const counter = hourCounter(NOON)
    for (const line of lines) counter.add(line)
    expect(stats).toEqual(counter.done())
  })
})
