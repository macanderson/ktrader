import { afterEach, describe, expect, it } from "vitest"

import { DAY, HOUR, hourStart } from "../format"
import type { Line } from "../format"
import { SealedError } from "../reader"
import { cleanFolders } from "../testing/files"
import { recording } from "../testing/stored"
import type { Recording } from "../testing/stored"
import { readCommand, USAGE, UsageError } from "./read-command"

afterEach(cleanFolders)

const HOUR_15 = "2027-01-05T15"
const T = hourStart(HOUR_15)
const A = "KXETH15M-27JAN051515-15"
const OPEN_AT = T + HOUR + 28 * DAY

const kalshi = (seenTs: number) => ({
  ts: seenTs - 2,
  seenTs,
  sentTs: seenTs - 1,
  seq: 1,
})
const LINES: [string, Line][] = [
  [
    "KXETH15M",
    {
      t: "snapshot",
      ...kalshi(T + 60_000),
      msg: {
        market_ticker: A,
        yes_dollars_fp: [
          ["0.4000", "10.00"],
          ["0.4100", "2.50"],
        ],
        no_dollars_fp: [["0.6000", "5.00"]],
      },
      src: "kalshi",
    },
  ],
  [
    "KXETH15M",
    {
      t: "gap",
      ts: null,
      seenTs: T + 120_000,
      id: "g",
      cause: "lost connection",
      fromTs: T + 110_000,
    },
  ],
]

async function run(
  test: Recording,
  args: string[],
  now = OPEN_AT,
  second: Recording["second"] | null = test.second
) {
  const out: string[] = []
  const logs: string[] = []
  await readCommand({
    args,
    primary: test.primary,
    second,
    now,
    out: (text) => out.push(text),
    log: (_, message) => logs.push(message),
  })
  return { out: out.join(""), logs }
}

const stored = async (): Promise<Recording> => {
  const test = await recording(["KXETH15M"], HOUR_15)
  await test.record(LINES, "2027-01-05T16")
  return test
}

describe("reading recordings at a terminal", () => {
  it("lists what was stored on a day, with the seal of every file", async () => {
    const test = await stored()
    const { out } = await run(test, ["list", "2027-01-05"], T + 2 * HOUR)
    const [head, file, ...rest] = out.trimEnd().split("\n")
    expect(head).toBe(
      "2027-01-05: 1 files. A file is sealed until 28 days after its hour ended. Do not read, plot or summarise a sealed file. The reader refuses one unless it is given a written reason, and logs that reason."
    )
    expect(file).toMatch(
      /^recordings\/2027-01-05\/2027-01-05T15\.KXETH15M\.ndjson\.gz {2}\d+ bytes {2}4 lines {2}1 gaps {2}2 copies {2}sealed until 2027-02-02T16:00:00\.000Z$/
    )
    expect(rest).toEqual([])
    expect((await run(test, ["list", "2027-01-05"])).out).toContain("  open\n")
  })

  it("prints every line of an hour", async () => {
    const test = await stored()
    const { out } = await run(test, ["lines", "KXETH15M", HOUR_15])
    const kinds = out
      .trimEnd()
      .split("\n")
      .map((line) => (JSON.parse(line) as Line).t)
    expect(kinds).toEqual(["header", "snapshot", "gap", "end"])
  })

  it("prints one order book at a moment", async () => {
    const test = await stored()
    const { out } = await run(test, [
      "book",
      "KXETH15M",
      HOUR_15,
      A,
      "2027-01-05T15:01:30Z",
    ])
    expect(out).toBe(
      `${A} at 2027-01-05T15:01:30.000Z\nbids: 0.4100 x 2.50, 0.4000 x 10.00\nasks: 0.6000 x 5.00\n`
    )
  })

  it("says so when the book is not known exactly at that moment", async () => {
    const test = await stored()
    const { out } = await run(test, [
      "book",
      "KXETH15M",
      HOUR_15,
      A,
      "2027-01-05T15:01:55Z",
    ])
    expect(out).toBe(
      `The order book of ${A} is not known exactly at that moment. It was in a gap, or not recorded yet.\n`
    )
  })

  it("asks for the right hour when the time is not in the one that was named", async () => {
    const test = await stored()
    for (const [time, hour] of [
      ["2027-01-05T18:30:00Z", "2027-01-05T18"],
      ["2027-01-05T16:00:00Z", "2027-01-05T16"],
      ["2027-01-05T14:59:59.999Z", "2027-01-05T14"],
    ] as const)
      await expect(
        run(test, ["book", "KXETH15M", HOUR_15, A, time])
      ).rejects.toThrow(
        `${time} is not in the hour ${HOUR_15}. Ask for the hour ${hour}.`
      )
  })

  it("keeps a sealed hour shut", async () => {
    const test = await stored()
    await expect(
      run(test, ["lines", "KXETH15M", HOUR_15], T + 2 * HOUR)
    ).rejects.toThrow(SealedError)
  })

  it("opens a sealed hour for a written reason, and keeps who asked", async () => {
    const test = await stored()
    const { out, logs } = await run(
      test,
      [
        "lines",
        "KXETH15M",
        HOUR_15,
        "--unseal",
        "Looking for the cause of a gap at 15:02.",
        "--who",
        "the owner",
        "--from",
        "second",
      ],
      T + 2 * HOUR
    )
    expect(out.split("\n")).toHaveLength(5)
    expect(logs).toEqual([
      "The sealed file recordings/2027-01-05/2027-01-05T15.KXETH15M.ndjson.gz was opened by the owner. Reason: Looking for the cause of a gap at 15:02.",
    ])
    // The note is kept in the store that was read.
    expect(await test.second.list("recordings/unsealed/")).toHaveLength(1)
    expect(await test.primary.list("recordings/unsealed/")).toEqual([])
  })

  it("explains itself when asked for something it does not know", async () => {
    const test = await stored()
    await expect(run(test, [])).rejects.toThrow(USAGE)
    await expect(run(test, ["delete", "everything"])).rejects.toThrow(
      UsageError
    )
    await expect(run(test, ["list", "yesterday"])).rejects.toThrow(
      'Nothing is stored for "yesterday" in the primary store. Write the day like 2026-11-20.'
    )
    await expect(
      run(test, ["book", "KXETH15M", HOUR_15, A, "noon"])
    ).rejects.toThrow(
      '"noon" is not a time. Write it like 2026-11-20T15:07:30Z.'
    )
    await expect(
      run(test, ["list", "2027-01-05", "--from", "second"], OPEN_AT, null)
    ).rejects.toThrow(
      "There is no second copy. RECORDER_SECOND_COPY is set to none."
    )
  })

  it("keeps Bitcoin's 15-minute hours shut, whatever the reason and the date", async () => {
    const test = await recording(["KXBTC15M"], HOUR_15)
    await test.record([], "2027-01-05T16")
    const later = OPEN_AT + 365 * DAY
    const reason = ["--unseal", "A reason that is long enough to be kept."]
    for (const args of [
      ["lines", "KXBTC15M", HOUR_15],
      ["book", "KXBTC15M", HOUR_15, A, "2027-01-05T15:07:30Z"],
    ])
      for (const more of [[], reason])
        await expect(run(test, [...args, ...more], later)).rejects.toThrow(
          /kept unseen for agents/
        )
    expect((await run(test, ["list", "2027-01-05"], later)).out).toContain(
      "shut until the January test has run"
    )
    // The hour before the seal is a file like any other, and there is none here.
    await expect(
      run(test, ["lines", "KXBTC15M", "2026-12-05T23"], later)
    ).rejects.toThrow(/is not in the/)
  })
})
