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
import { rowsFor } from "./lake-rows"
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
})
