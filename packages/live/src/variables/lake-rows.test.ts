import { DAY_MS } from "@ktrader/core/variables/past"
import { createRegistry } from "@ktrader/core/variables/registry"
import {
  ALL_SETTINGS,
  madeUpMarket,
  TEST_SETTINGS,
} from "@ktrader/core/variables/testing"
import { closeOf } from "@ktrader/kalshi/tickers"
import { describe, expect, it } from "vitest"

import { arrivedNs } from "./lake-events"
import type { LakeRow } from "./lake-events"
import { firstMinuteOf, rowsFor } from "./lake-rows"
import type { Asked, Lake } from "./lake-rows"
import { linesOf, rowsOf } from "./made-up-hour"
import { candleRowsOf, candlesOf, listed, strikeSaid } from "./made-up-news"
import { fillSecondTable } from "./second-table"

const OWN = "KXETH15M-30JAN021215-15"
const INDEX = "ETHUSD_RTI"
const OPEN = (closeOf(OWN) ?? 0) - 15 * 60_000
const MIDNIGHT = OPEN - (OPEN % DAY_MS)
const START = OPEN - 60_000
const market = { asset: "KXETH15M", of: "market" } as const

/** Three minutes of a contract that was listed twenty days before. */
const some = rowsOf(
  linesOf(
    madeUpMarket({
      ...{ seed: 8, from: START, seconds: 180, ticker: OWN, index: INDEX },
    }),
    START
  )
)
const long = OPEN - 20 * DAY_MS
const life = rowsOf(
  [listed(OWN, long), strikeSaid(OWN, 50_010, OPEN + 1_000)].map(
    ({ kind, msg, seenTs }, i) => ({
      ...{ at: seenTs, type: "message", channel: "market_lifecycle_v2" },
      ...{ kind, seq: i + 1, msg, sentTs: seenTs - 5 },
    })
  )
)
const answers: Record<Asked["of"], readonly LakeRow[]> = {
  market: some.filter(({ table }) => table !== "index_1s"),
  index: some.filter(({ table }) => table === "index_1s"),
  life,
  minute: candleRowsOf(candlesOf(OWN, OPEN, 2)),
}

function madeUpLake() {
  const asked: [string, number, number][] = []
  const lake: Lake = {
    check: () => Promise.reject(new Error("Nobody asks this here.")),
    async *rows({ asset, of }, from, until) {
      await Promise.resolve()
      asked.push([`${asset} ${of}`, (START - from) / DAY_MS, until])
      yield* answers[of]
    },
  }
  return { lake, asked }
}
const listOf = async (rows: AsyncIterable<LakeRow>): Promise<LakeRow[]> => {
  const list: LakeRow[] = []
  for await (const row of rows) list.push(row)
  return list
}

describe("the rows of a market", () => {
  const all = createRegistry(ALL_SETTINGS)
  const until = MIDNIGHT + DAY_MS

  it("come with its facts and minutes from long before, in the order in which they were known", async () => {
    const { lake, asked } = madeUpLake()
    const rows = await listOf(rowsFor(lake, all, market, START, until))
    expect(asked).toEqual([
      ["KXETH15M market", 0, until],
      // A month and a day, and the longest contract.
      ["KXETH15M life", 32, until],
      ["KXETH15M minute", 8, until],
    ])
    const order = rows.map((row) => BigInt(arrivedNs(row)))
    expect(order).toEqual(order.toSorted((a, b) => (a < b ? -1 : 1)))
    expect(new Set(rows.map(({ table }) => table))).toEqual(
      new Set([
        ...["life", "notes", "book_full", "book_changes"],
        ...["trades", "candles_1m"],
      ])
    )
  })

  it("are asked for as before when no variable reads more", async () => {
    const { lake, asked } = madeUpLake()
    const old = createRegistry(TEST_SETTINGS)
    await listOf(rowsFor(lake, old, market, START, until))
    expect(asked).toEqual([["KXETH15M market", 0, until]])
  })

  it("make the same tallies without the facts, which are left out for them", async () => {
    const tally = async (forTallies: boolean) => {
      const { lake, asked } = madeUpLake()
      const rows = rowsFor(lake, all, market, START, until, { forTallies })
      const { tallies } = await fillSecondTable(rows, {
        ...{ registry: all, from: MIDNIGHT, until, startTs: START },
        tallies: [],
      })
      return { tallies, asked: asked.map(([what]) => what) }
    }
    const [few, whole] = [await tally(true), await tally(false)]
    expect(few.asked).toEqual(["KXETH15M market", "KXETH15M minute"])
    expect(whole.asked).toHaveLength(3)
    expect(few.tallies).toEqual(whole.tallies)
    const sizes = Object.values(few.tallies[0]?.hours ?? {}).flatMap((one) =>
      Object.keys(one)
    )
    expect(sizes).toContain("minute_contracts_1m_v1")
  })

  describe("of a contract that is open over midnight", () => {
    const LONG = "KXETHD-30JAN0217-T3000"
    const spans = createRegistry({ ...ALL_SETTINGS, minuteSpans: [1, 5] })
    const since = MIDNIGHT - 60_000
    const books = rowsOf(
      linesOf(
        madeUpMarket({
          ...{ seed: 9, from: since, seconds: 600, ticker: LONG, index: INDEX },
        }),
        since
      )
    ).filter(({ table }) => table !== "index_1s")
    const bars = candleRowsOf(candlesOf(LONG, MIDNIGHT - 30 * 60_000, 45))
    /** The tally of the day when the lake has the bars of the minutes from `first` on. */
    const tallyWith = async (first: number, forTallies = true) => {
      const lake: Lake = {
        check: () => Promise.reject(new Error("Nobody asks this here.")),
        async *rows({ of }, from, until) {
          await Promise.resolve()
          if (of === "market") yield* books
          if (of === "minute")
            yield* bars.filter((row) => {
              const end = Number(row.end_ts) * 1_000
              return end >= from && end < until && end - 60_000 >= first
            })
        },
      }
      const asset = { asset: "KXETHD", of: "market" } as const
      const rows = rowsFor(lake, spans, asset, since, until, { forTallies })
      const { tallies } = await fillSecondTable(rows, {
        ...{ registry: spans, from: MIDNIGHT, until, startTs: since },
        tallies: [],
      })
      return tallies[0]?.hours["0"]
    }
    const first = firstMinuteOf(spans, MIDNIGHT)

    // Much to work out: a busy machine needs longer than the usual five seconds.
    it("needs the bars of the minutes before it, back to the first that a span reads", async () => {
      const whole = await tallyWith(0, false)
      expect(whole?.minute_contracts_5m_v1?.seconds).toBeGreaterThan(0)
      expect(await tallyWith(0)).toEqual(whole)
      expect(await tallyWith(first)).toEqual(whole)
      // With one fewer the day is another one, and a tally is never made again.
      expect(await tallyWith(first + 60_000)).not.toEqual(whole)
    }, 60_000)
  })
})
