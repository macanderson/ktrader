import { describe, expect, it } from "vitest"

import { INDEX_STREAM, SPOT_STREAM } from "../families"
import { HOUR, hourOf, hourStart, MINUTE, SECOND } from "../format"
import { hourCounter } from "../pack"
import { clockLine } from "../testing/clock"
import type { Block } from "./blocks"
import { carryOf, joinBlocks, joinHour as joinAtOnce } from "./join"
import type { Carry, ShiftLines } from "./join"
import {
  bidAt,
  brief,
  delta,
  follow,
  gap,
  halt,
  news,
  quote,
  read,
  reading,
  resume,
  snapshot,
  trade,
  unfollow,
} from "./testing/lines"

const FAMILY = "KXBTC15M"
const HOUR_NAME = "2027-01-05T12"
const T = hourStart(HOUR_NAME)
const K = `${FAMILY}-27JAN051215-15`
const L = `${FAMILY}-27JAN051230-30`
const A = "20270105T120100000Zaaaa"
const B = "20270105T120800000Zbbbb"

const BID = "0.4800"
const book = (seenTs: number, qty: string, ticker = K, seq = 1): string =>
  snapshot(seenTs, ticker, [[BID, qty]], [["0.5200", "5.00"]], seq)
const more = (seenTs: number, change: string, seq: number, ticker = K) =>
  delta(seenTs, ticker, "yes", BID, change, seq)

/** A shift that began in the hour: its first gap, the market, its book, the end of the gap, then `rest`. */
function fresh(
  shift: string,
  startedTs: number,
  qty: string,
  rest: string[],
  toTs: number,
  provenTs: number | null = toTs
): ShiftLines {
  return {
    shift,
    startedTs,
    lines: [
      gap(startedTs, "restart-first", "restart", null),
      follow(startedTs + 40, K),
      book(startedTs + 50, qty),
      resume(startedTs + 300, "restart-first"),
      ...rest,
    ],
    later: [],
    toTs,
    provenTs,
  }
}

/** The lines in blocks of one, two and three, as if every part held next to nothing. */
function blocksOf(lines: readonly string[]): Block[] {
  const blocks: Block[] = []
  let first = 0
  while (first < lines.length) {
    const some = lines.slice(first, first + (blocks.length % 3) + 1)
    blocks.push({ count: some.length, read: () => some })
    first += some.length
  }
  return blocks
}

/** Joins an hour twice: from whole lists of lines, and from small blocks. Both have to give the same file. */
function joinHour(
  ...[stream, hour, shifts, carry]: Parameters<typeof joinAtOnce>
): string[] {
  const lines = joinAtOnce(stream, hour, shifts, carry)
  const parts = shifts.map((shift) => ({
    ...shift,
    lines: blocksOf(shift.lines),
    later: blocksOf(shift.later),
  }))
  expect([...joinBlocks(stream, hour, parts, carry)].flat()).toEqual(lines)
  return lines
}

const join = (shifts: ShiftLines[], carry: Carry | null = null): string[] =>
  joinHour(FAMILY, HOUR_NAME, shifts, carry)

const noCarry: Carry = {
  followed: new Set(),
  known: new Set(),
  gaps: [],
  seen: new Set(),
  halted: new Map(),
  scopes: new Set(),
}

describe("joining the shifts of an hour", () => {
  it("writes one shift as the recorder on a server would, with a gap before its books and after its end", () => {
    const lines = join([
      fresh(
        A,
        T + MINUTE,
        "10.00",
        [more(T + 2 * MINUTE, "5.00", 2), trade(T + 3 * MINUTE, K, "t1")],
        T + 10 * MINUTE,
        T + 9 * MINUTE
      ),
    ])
    const [header] = read(lines)
    expect(header).toMatchObject({
      t: "header",
      stream: FAMILY,
      hour: HOUR_NAME,
      seenTs: T,
      bookPrices: "yes",
    })
    expect(brief(lines, T)).toEqual([
      "0 gap all restart from unknown",
      "60040 follow " + K,
      "60050 book " + K + " kalshi",
      "60300 resume",
      "120000 change " + K + " 5.00",
      "180000 trade t1",
      // Nobody vouches for a book after the shift's last order book message.
      "540001 gap all restart from 540000",
    ])
    expect(read(lines).at(-1)).toEqual({
      t: "end",
      ts: null,
      seenTs: T + HOUR,
      lines: lines.length - 1,
    })
  })

  it("leaves out what a shift says of its clock: a file of many machines has no single one", () => {
    const shift = fresh(A, T + MINUTE, "10.00", [], T + 10 * MINUTE)
    const clock = JSON.stringify(clockLine(T + 5 * MINUTE))
    expect(join([{ ...shift, lines: [...shift.lines, clock] }])).toEqual(
      join([shift])
    )
  })

  it("follows one shift for as long as it knows the book, then goes on with the next one's whole book", async () => {
    const lines = join([
      fresh(
        A,
        T + MINUTE,
        "10.00",
        [more(T + 2 * MINUTE, "5.00", 2), more(T + 500 * SECOND, "1.00", 3)],
        T + 600 * SECOND,
        T + 500 * SECOND
      ),
      // The second shift hears the same change two milliseconds later.
      fresh(
        B,
        T + 8 * MINUTE,
        "15.00",
        [
          more(T + 500 * SECOND + 2, "1.00", 2),
          more(T + 700 * SECOND, "4.00", 3),
        ],
        T + 900 * SECOND,
        T + 700 * SECOND
      ),
    ])
    expect(brief(lines, T)).toEqual([
      "0 gap all restart from unknown",
      "60040 follow " + K,
      "60050 book " + K + " kalshi",
      "60300 resume",
      "120000 change " + K + " 5.00",
      "500000 change " + K + " 1.00",
      // The first shift vouches up to its last message. From the next millisecond the second one is followed.
      "500001 book " + K + " handover " + B,
      "500002 change " + K + " 1.00",
      "700000 change " + K + " 4.00",
      "700001 gap all restart from 700000",
    ])
    expect(await bidAt(lines, K, T + 3 * MINUTE)).toBe("4800 x 1500")
    expect(await bidAt(lines, K, T + 500 * SECOND)).toBe("4800 x 1600")
    // The second shift had not heard the last change yet: its own book, never a mix of the two.
    expect(await bidAt(lines, K, T + 500 * SECOND + 1)).toBe("4800 x 1500")
    expect(await bidAt(lines, K, T + 500 * SECOND + 2)).toBe("4800 x 1600")
    expect(await bidAt(lines, K, T + 700 * SECOND)).toBe("4800 x 2000")
    expect(await bidAt(lines, K, T + 700 * SECOND + 1)).toBeNull()
  })

  it.each([
    ["in the middle of the hour", T + 5 * MINUTE, "handover", T + MINUTE],
    ["at the top of the hour", T, "checkpoint", null],
  ] as const)(
    "says which changes its own copy holds, for those that still follow it %s",
    async (_, turn, src, firstTs) => {
      const clocked = (text: string, clock: number): string => {
        const line = JSON.parse(text) as { msg: object }
        return JSON.stringify({ ...line, msg: { ...line.msg, clock } })
      }
      const second: ShiftLines = {
        shift: B,
        startedTs: turn - MINUTE,
        lines: [
          gap(turn - MINUTE, "restart-first", "restart", null),
          follow(turn - MINUTE, K),
          clocked(book(turn - 10, "3.00"), 102),
          resume(turn - 5, "restart-first"),
          // The book above has this one already.
          clocked(more(turn + 20, "3.00", 2), 101),
          clocked(more(turn + 30, "1.00", 3), 103),
        ],
        later: [],
        toTs: turn + MINUTE,
        provenTs: turn + MINUTE,
      }
      const lines = join([
        ...(firstTs === null ? [] : [fresh(A, firstTs, "3.00", [], turn - 1)]),
        second,
      ])
      const copies = read(lines).filter(
        (line) => line.t === "snapshot" && line.src === src
      )
      expect(copies).toMatchObject([{ seenTs: turn, msg: { clock: 102 } }])
      expect(await bidAt(lines, K, turn)).toBe("4800 x 300")
      expect(await bidAt(lines, K, turn + 20)).toBe("4800 x 300")
      expect(await bidAt(lines, K, turn + 30)).toBe("4800 x 400")
    }
  )

  it("marks the time between two shifts that do not overlap as a gap", async () => {
    const lines = join([
      fresh(A, T + MINUTE, "10.00", [], T + 5 * MINUTE),
      fresh(B, T + 6 * MINUTE, "12.00", [], T + 9 * MINUTE),
    ])
    expect(brief(lines, T)).toEqual([
      "0 gap all restart from unknown",
      "60040 follow " + K,
      "60050 book " + K + " kalshi",
      "60300 resume",
      "300001 gap all restart from 300000",
      "360050 book " + K + " kalshi",
      "360300 resume",
      "540001 gap all restart from 540000",
    ])
    expect(await bidAt(lines, K, T + 5 * MINUTE)).toBe("4800 x 1000")
    expect(await bidAt(lines, K, T + 5 * MINUTE + 30 * SECOND)).toBeNull()
    expect(await bidAt(lines, K, T + 7 * MINUTE)).toBe("4800 x 1200")
    const stats = hourCounter(HOUR_NAME)
    for (const line of lines) stats.add(line)
    expect(stats.done().gaps.map(({ fromTs, toTs }) => [fromTs, toTs])).toEqual(
      [
        [null, T + MINUTE + 300],
        [T + 5 * MINUTE, T + 6 * MINUTE + 300],
        [T + 9 * MINUTE, null],
      ]
    )
  })

  it("leaves a shift where its own gap reaches back to, and needs no gap when another shift knows the book", async () => {
    const lines = join([
      fresh(
        A,
        T + MINUTE,
        "10.00",
        [
          more(T + 2 * MINUTE, "5.00", 2),
          // A message was skipped: everything since the last one is in doubt.
          gap(T + 4 * MINUTE, "g1", "sequence gap", T + 2 * MINUTE),
          more(T + 4 * MINUTE, "9.00", 4),
          book(T + 4 * MINUTE + 80, "30.00", K, 5),
          resume(T + 4 * MINUTE + 90, "g1"),
        ],
        T + 10 * MINUTE
      ),
      fresh(
        B,
        T + 90 * SECOND,
        "10.00",
        [more(T + 2 * MINUTE + 1, "5.00", 2), more(T + 3 * MINUTE, "6.00", 3)],
        T + 5 * MINUTE
      ),
    ])
    expect(brief(lines, T)).toEqual([
      "0 gap all restart from unknown",
      "60040 follow " + K,
      "60050 book " + K + " kalshi",
      "60300 resume",
      "120000 change " + K + " 5.00",
      // The second shift's book of that moment already holds the change it heard in it.
      "120001 book " + K + " handover " + B,
      "180000 change " + K + " 6.00",
      "300001 book " + K + " handover " + A,
      "600001 gap all restart from 600000",
    ])
    expect(await bidAt(lines, K, T + 2 * MINUTE + 1)).toBe("4800 x 1500")
    expect(await bidAt(lines, K, T + 3 * MINUTE + 1)).toBe("4800 x 2100")
    expect(await bidAt(lines, K, T + 6 * MINUTE)).toBe("4800 x 3000")
    // Not one line of the first shift's doubtful time is in the file.
    expect(lines.join("\n")).not.toContain('"delta_fp":"9.00"')
  })

  it("takes every trade, piece of news and index reading once, from the shift that heard it first", () => {
    const lines = join([
      fresh(
        A,
        T + MINUTE,
        "10.00",
        [
          trade(T + 2 * MINUTE + 9, K, "t1"),
          news(T + 3 * MINUTE, K, "determined"),
          trade(T + 4 * MINUTE, K, "t3"),
        ],
        T + 10 * MINUTE
      ),
      fresh(
        B,
        T + 90 * SECOND,
        "10.00",
        [
          trade(T + 2 * MINUTE + 4, K, "t1"),
          trade(T + 2 * MINUTE + 30, K, "t2"),
          news(T + 3 * MINUTE + 2, K, "determined"),
        ],
        T + 10 * MINUTE
      ),
    ])
    expect(
      brief(lines, T).filter((line) => / (trade|news) /.test(line))
    ).toEqual([
      "120004 trade t1",
      "120030 trade t2",
      "180000 news determined",
      "240000 trade t3",
    ])
  })

  it("leaves out what the hour before already holds, and carries its open gaps and markets over", async () => {
    const before = [
      '{"t":"header","ts":null,"seenTs":0,"format":1,"stream":"KXBTC15M","hour":"2027-01-05T11","recorder":"0.1.0","bookPrices":"yes","sealedUntilTs":0}',
      follow(T - 50 * MINUTE, K),
      book(T - 50 * MINUTE + 10, "10.00"),
      follow(T - 40 * MINUTE, L),
      book(T - 40 * MINUTE + 10, "7.00", L),
      trade(T - 5, K, "late"),
      gap(T - 9 * MINUTE, "old", "book mismatch", T - 10 * MINUTE, L),
      gap(T - 2 * MINUTE, "news-1", "sequence gap", T - 3 * MINUTE, "news"),
    ]
    const carry = await carryOf(read(before))
    expect([...carry.followed].sort()).toEqual([K, L])
    expect([...carry.known]).toEqual([K])
    expect(carry.gaps.map(({ id }) => id)).toEqual(["old", "news-1"])
    expect([...carry.seen]).toEqual(["trade late"])

    // A shift that ran through the turn of the hour starts the new one with its own copies.
    const running: ShiftLines = {
      shift: A,
      startedTs: T - 5 * MINUTE,
      lines: [
        follow(T, K),
        follow(T, L),
        gap(T, "x", "book mismatch", T - 10 * MINUTE, L, true),
        gap(T, "y", "sequence gap", T - 3 * MINUTE, "news", true),
        snapshot(T, K, [[BID, "10.00"]], [], null, "checkpoint"),
        trade(T + 3, K, "late"),
        trade(T + 9, K, "new"),
        book(T + MINUTE, "8.00", L, 7),
        resume(T + MINUTE + 5, "x"),
        resume(T + 2 * MINUTE, "y"),
      ],
      later: [],
      toTs: T + 20 * MINUTE,
      provenTs: T + 20 * MINUTE,
    }
    const lines = join([running], carry)
    expect(brief(lines, T)).toEqual([
      "0 gap news sequence gap from -180000 carried",
      "0 book " + K + " checkpoint",
      "0 gap " + L + " book mismatch from -600000 carried",
      "9 trade new",
      "60000 book " + L + " kalshi",
      "60000 resume",
      "120000 resume",
      "1200001 gap all restart from 1200000",
    ])
    // The gaps keep the names they had in the hour before, so that they count as one.
    expect(
      read(lines).flatMap((line) => (line.t === "gap" ? line.id : []))
    ).toEqual(["news-1", "old", `${FAMILY}-${T + 20 * MINUTE + 1}-all`])
    expect(await bidAt(lines, K, T + 1)).toBe("4800 x 1000")
  })

  it("says that a market is recorded when the first shift takes it up and when the last lets it go", () => {
    const lines = join(
      [
        fresh(
          A,
          T + MINUTE,
          "10.00",
          [
            follow(T + 3 * MINUTE, L),
            book(T + 3 * MINUTE + 20, "7.00", L, 2),
            unfollow(T + 6 * MINUTE, K),
          ],
          T + 10 * MINUTE
        ),
        fresh(
          B,
          T + 2 * MINUTE,
          "10.00",
          [
            follow(T + 3 * MINUTE + 200, L),
            book(T + 3 * MINUTE + 230, "7.00", L, 2),
            unfollow(T + 6 * MINUTE + 100, K),
          ],
          T + 10 * MINUTE
        ),
      ],
      noCarry
    )
    expect(brief(lines, T).filter((line) => /follow|gap/.test(line))).toEqual([
      "0 gap all restart from -1",
      "60040 follow " + K,
      "180000 follow " + L,
      // No gap for a market that nobody records any more.
      "360100 unfollow " + K,
      "600001 gap all restart from 600000",
    ])
  })

  it("marks one market as a gap when only its book is lost, and ends the gap with the next whole book", async () => {
    const lines = join(
      [
        fresh(
          A,
          T + MINUTE,
          "10.00",
          [
            gap(T + 3 * MINUTE, "m", "book mismatch", T + 2 * MINUTE, K),
            book(T + 3 * MINUTE + 50, "11.00", K, 4),
            resume(T + 3 * MINUTE + 60, "m"),
          ],
          T + 10 * MINUTE
        ),
      ],
      noCarry
    )
    expect(brief(lines, T).slice(1)).toEqual([
      "60040 follow " + K,
      "60050 book " + K + " kalshi",
      "60300 resume",
      "120001 gap " + K + " book mismatch from 120000",
      "180050 book " + K + " kalshi",
      "180050 resume",
      "600001 gap all restart from 600000",
    ])
    expect(await bidAt(lines, K, T + 2 * MINUTE)).toBe("4800 x 1000")
    expect(await bidAt(lines, K, T + 2 * MINUTE + 1)).toBeNull()
    expect(await bidAt(lines, K, T + 4 * MINUTE)).toBe("4800 x 1100")
  })

  it("says a book again after a gap of the whole family that another shift's book outlasts", async () => {
    // The first shift ends while the second has the book, but has not yet read the list of markets.
    const second: ShiftLines = {
      shift: B,
      startedTs: T + 4 * MINUTE,
      lines: [
        gap(T + 4 * MINUTE, "restart-first", "restart", null),
        follow(T + 4 * MINUTE + 40, K),
        book(T + 4 * MINUTE + 50, "10.00"),
        more(T + 5 * MINUTE + 500, "2.00", 2),
        resume(T + 6 * MINUTE, "restart-first"),
      ],
      later: [],
      toTs: T + 10 * MINUTE,
      provenTs: T + 10 * MINUTE,
    }
    const lines = join(
      [fresh(A, T + MINUTE, "10.00", [], T + 5 * MINUTE), second],
      noCarry
    )
    expect(brief(lines, T).slice(1)).toEqual([
      "60040 follow " + K,
      "60050 book " + K + " kalshi",
      "60300 resume",
      "300001 gap all restart from 300000",
      "300001 book " + K + " handover " + B,
      "300500 change " + K + " 2.00",
      "360000 resume",
      "600001 gap all restart from 600000",
    ])
    // The gap line empties every book for a reader. The book right after it brings this one back.
    expect(await bidAt(lines, K, T + 5 * MINUTE + 1)).toBe("4800 x 1000")
    expect(await bidAt(lines, K, T + 5 * MINUTE + 600)).toBe("4800 x 1200")
  })

  it("marks news about markets as missing while no shift had all of it", () => {
    const lines = join(
      [
        fresh(
          A,
          T + MINUTE,
          "10.00",
          [
            gap(T + 3 * MINUTE, "n", "sequence gap", T + 2 * MINUTE, "news"),
            resume(T + 4 * MINUTE, "n"),
          ],
          T + 10 * MINUTE
        ),
      ],
      noCarry
    )
    expect(brief(lines, T).filter((line) => /news|resume/.test(line))).toEqual([
      "60300 resume",
      "120001 gap news sequence gap from 120000",
      "240000 resume",
    ])
  })

  it("gives the same file whatever order the shifts come in, and every time", () => {
    const shifts = [
      fresh(
        A,
        T + MINUTE,
        "10.00",
        [more(T + 2 * MINUTE, "5.00", 2)],
        T + 400_000
      ),
      fresh(
        B,
        T + 5 * MINUTE,
        "15.00",
        [more(T + 7 * MINUTE, "1.00", 2)],
        T + 900_000
      ),
    ]
    const once = join(shifts)
    expect(join([...shifts].reverse())).toEqual(once)
    expect(join(shifts)).toEqual(once)
  })

  it("reads a shift's lines of the next hour only for doubts that reach back", async () => {
    const shift: ShiftLines = {
      ...fresh(A, T + 50 * MINUTE, "10.00", [], T + HOUR + 5 * MINUTE),
      later: [
        follow(T + HOUR, K),
        snapshot(T + HOUR, K, [[BID, "10.00"]], [], null, "checkpoint"),
        // Found after the hour: the last minute of it is in doubt.
        gap(T + HOUR + 20, "late", "sequence gap", T + 59 * MINUTE),
        trade(T + HOUR + 30, K, "next"),
      ],
    }
    const lines = join([shift], noCarry)
    expect(brief(lines, T).slice(-1)).toEqual([
      "3540001 gap all sequence gap from 3540000",
    ])
    expect(lines.join("\n")).not.toContain('"next"')
    expect(await bidAt(lines, K, T + 59 * MINUTE)).toBe("4800 x 1000")
    expect(await bidAt(lines, K, T + 59 * MINUTE + 1)).toBeNull()
    expect(hourOf(read(lines).at(-2)?.seenTs ?? 0)).toBe(HOUR_NAME)
  })
})

describe("joining the official index", () => {
  const index = (
    shift: string,
    startedTs: number,
    seconds: number[],
    toTs: number
  ): ShiftLines => ({
    shift,
    startedTs,
    lines: [
      gap(startedTs, `i-${shift}`, "restart", null, "BTC"),
      ...seconds.flatMap((second, i) => [
        reading(T + second * SECOND + 40, "BTC", T + second * SECOND, 60_000),
        ...(i === 0 ? [resume(T + second * SECOND + 40, `i-${shift}`)] : []),
      ]),
    ],
    later: [],
    toTs,
    provenTs: null,
  })

  it("takes each second's reading once and marks the seconds nobody recorded", () => {
    const lines = joinHour(
      INDEX_STREAM,
      HOUR_NAME,
      [
        index(A, T + 60 * SECOND, [61, 62, 63], T + 64 * SECOND),
        index(B, T + 62 * SECOND, [63, 64], T + 65 * SECOND),
        index(
          "20270105T120200000Zcccc",
          T + 120 * SECOND,
          [121],
          T + 122 * SECOND
        ),
      ],
      null
    )
    expect(brief(lines, T)).toEqual([
      "0 gap BTC restart from unknown",
      "61040 index BTC 60000",
      "61040 resume",
      "62040 index BTC 60000",
      "63040 index BTC 60000",
      "64040 index BTC 60000",
      "65001 gap BTC restart from 65000",
      "121040 index BTC 60000",
      "121040 resume",
      "122001 gap BTC restart from 122000",
    ])
  })

  it("marks a coin as missing when the hour before had it and this hour says nothing about it", async () => {
    const before = joinHour(
      INDEX_STREAM,
      hourOf(T - HOUR),
      [
        {
          ...index(A, T - 10 * SECOND, [-5, -4, -3, -2, -1], T + 500),
          // The shift was cut off half a second into this hour.
          later: [],
        },
      ],
      null
    )
    const carry = await carryOf(read(before))
    expect([...carry.scopes]).toEqual(["BTC"])
    expect(carry.gaps).toEqual([])
    const lines = joinHour(
      INDEX_STREAM,
      HOUR_NAME,
      [
        {
          shift: A,
          startedTs: T - 10 * SECOND,
          lines: [],
          later: [],
          toTs: T + 500,
          provenTs: null,
        },
        index(B, T + 60 * SECOND, [61], T + 62 * SECOND),
      ],
      carry
    )
    expect(brief(lines, T)).toEqual([
      "0 gap BTC restart from -1",
      "61040 index BTC 60000",
      "61040 resume",
      "62001 gap BTC restart from 62000",
    ])
  })
})

describe("joining exchange prices", () => {
  const KEY = "kraken:BTC"
  const spot = (
    shift: string,
    startedTs: number,
    rest: string[],
    toTs: number
  ): ShiftLines => ({
    shift,
    startedTs,
    lines: [
      gap(startedTs, `s-${shift}`, "restart", null, KEY),
      resume(startedTs + 100, `s-${shift}`),
      quote(startedTs + 100, "kraken", "BTC", 60_000),
      ...rest,
    ],
    later: [],
    toTs,
    provenTs: null,
  })

  it("follows one shift per exchange and says how things stand when it goes on with the next", () => {
    const lines = joinHour(
      SPOT_STREAM,
      HOUR_NAME,
      [
        spot(
          A,
          T + MINUTE,
          [quote(T + 2 * MINUTE, "kraken", "BTC", 60_010)],
          T + 5 * MINUTE
        ),
        spot(
          B,
          T + 4 * MINUTE,
          [
            halt(T + 4 * MINUTE + 500, "kraken", "BTC", "maintenance"),
            quote(T + 6 * MINUTE, "kraken", "BTC", 60_020),
            halt(T + 6 * MINUTE, "kraken", "BTC", null),
          ],
          T + 8 * MINUTE
        ),
      ],
      null
    )
    expect(brief(lines, T)).toEqual([
      "0 gap kraken:BTC restart from unknown",
      "60100 resume",
      "60100 quote kraken:BTC 60000",
      "120000 quote kraken:BTC 60010",
      // The second shift takes over: the exchange had stopped matching by then.
      "300001 halt kraken:BTC maintenance",
      "360000 quote kraken:BTC 60020",
      "360000 halt kraken:BTC over",
      "480001 gap kraken:BTC restart from 480000",
    ])
  })

  it("says that a halt is over before the first price of a shift that did not see it begin", async () => {
    const before = [
      quote(T + MINUTE + 500, "kraken", "BTC", 60_010),
      halt(T + 2 * MINUTE, "kraken", "BTC", "maintenance"),
    ]
    const started = T + 3 * MINUTE
    const first = quote(T + 5 * MINUTE, "kraken", "BTC", 60_020)
    const during = [
      halt(started + 500, "kraken", "BTC", "maintenance"),
      halt(T + 4 * MINUTE, "kraken", "BTC", null),
    ]
    for (const heard of [during, []]) {
      const later: ShiftLines = {
        ...spot(B, started, [], T + 8 * MINUTE),
        lines: [
          gap(started, "s-late", "restart", null, KEY),
          ...heard,
          resume(T + 5 * MINUTE, "s-late"),
          first,
        ],
      }
      const lines = joinHour(
        SPOT_STREAM,
        HOUR_NAME,
        [spot(A, T + MINUTE, before, T + 4 * MINUTE - 1), later],
        null
      )
      expect(brief(lines, T)).toEqual([
        "0 gap kraken:BTC restart from unknown",
        "60100 resume",
        "60100 quote kraken:BTC 60000",
        "60500 quote kraken:BTC 60010",
        "120000 halt kraken:BTC maintenance",
        "240000 gap kraken:BTC restart from 239999",
        "300000 resume",
        "300000 halt kraken:BTC over",
        "300000 quote kraken:BTC 60020",
        "480001 gap kraken:BTC restart from 480000",
      ])
      expect((await carryOf(read(lines))).halted.get(KEY) ?? null).toBeNull()
    }
  })

  it("writes the gap of an exchange that never sent a price", () => {
    const started = T + MINUTE
    const silent = "bitstamp:BTC"
    const shift = spot(A, started, [], T + 5 * MINUTE)
    const lines = joinHour(
      SPOT_STREAM,
      HOUR_NAME,
      [
        {
          ...shift,
          lines: [
            gap(started, "s-silent", "restart", null, silent),
            ...shift.lines,
          ],
        },
      ],
      null
    )
    expect(brief(lines, T)).toEqual([
      "0 gap bitstamp:BTC restart from unknown",
      "0 gap kraken:BTC restart from unknown",
      "60100 resume",
      "60100 quote kraken:BTC 60000",
      "300001 gap kraken:BTC restart from 300000",
    ])
  })
})
