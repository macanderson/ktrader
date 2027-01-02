import { DAY_MS } from "@ktrader/core/variables/past"
import { createRegistry } from "@ktrader/core/variables/registry"
import {
  madeUpMarket,
  NOON,
  TEST_SETTINGS,
  TICKER,
} from "@ktrader/core/variables/testing"
import { closeOf } from "@ktrader/kalshi/tickers"
import { describe, expect, it } from "vitest"

import { createLakeReader, parseLakeRow } from "./lake-events"
import type { LakeRow } from "./lake-events"
import { linesOf, rowsOf } from "./made-up-hour"
import { describe as describeColumns, fillSecondTable } from "./second-table"
import type { TableRow } from "./second-table"

const registry = createRegistry(TEST_SETTINGS)
const MIDNIGHT = NOON - (NOON % DAY_MS)

const row = (table: string, own: Record<string, unknown>): LakeRow => ({
  table,
  recv_ns: "1893585600123456789",
  node: "a",
  src_key: "tape/v1/node=a/stream=books-07/1.tsv.zst",
  src_line: 1,
  ts_ms: "1893585600100",
  sent_ms: "1893585600110",
  extra: "{}",
  ticker: TICKER,
  ...own,
})
const change = (own: Record<string, unknown> = {}): LakeRow =>
  row("book_changes", { side: "no", price: "0.47", delta: "-3", ...own })
const seenTs = 1_893_585_600_123

describe("a row of the lake", () => {
  it("is exact: whole milliseconds, prices and contracts as whole numbers", () => {
    expect(createLakeReader()(change())).toEqual([
      {
        type: "change",
        ticker: TICKER,
        ts: 1_893_585_600_100,
        side: "ask",
        price: 4_700,
        delta: -300,
        seenTs,
      },
    ])
  })

  it("has the same numbers, whether the lake sends them as numbers or as text", () => {
    const line = (quote: string): string =>
      `{"table":"book_full","recv_ns":${quote}1893585600999999999${quote},"node":"a","src_key":"stream=books-07","sent_ms":${quote}0${quote},` +
      `"ticker":"${TICKER}","yes":[{"price":${quote}0.0199${quote},"qty":${quote}9007199254740.99${quote}}],"no":[]}`
    const [numbers, text] = [line(""), line('"')].map(parseLakeRow)
    expect(numbers).toEqual(text)
    // As a number of JavaScript it would be 1893585601000000000, a millisecond later.
    expect(createLakeReader()(numbers as LakeRow)).toEqual([
      {
        ...{ type: "book", ticker: TICKER, ts: null, asks: [] },
        bids: [[199, 900_719_925_474_099]],
        seenTs: 1_893_585_600_999,
      },
    ])
  })

  it("keeps a message as it was sent, with the numbers in it", () => {
    const body = '{"msg":{"ts_ms":12,"value":"1.50","n":-3e5}}'
    const [read] = [`{"n":7,"is":true,"body":${JSON.stringify(body)}}`].map(
      parseLakeRow
    )
    expect(read).toEqual({ n: "7", is: true, body })
  })

  it("of another node ends the books of its stream, and of no other stream", () => {
    const read = createLakeReader()
    read(change())
    read(change({ ticker: "OTHER" }))
    read(
      change({
        ticker: "ELSEWHERE",
        src_key: "tape/v1/node=a/stream=books-08/1.tsv.zst",
      })
    )
    expect(read(change({ node: "b" }))[0]).toEqual({
      type: "gap",
      stream: "book",
      tickers: [TICKER, "OTHER"],
      seenTs,
    })
    expect(read(change({ node: "b" }))).toHaveLength(1)
  })

  it("that cannot be read stops the job", () => {
    const read = createLakeReader()
    expect(() => read(change({ recv_ns: 1.8935856e18 }))).toThrow()
    expect(() => read(change({ price: 0.47 }))).toThrow()
    expect(() => read(row("quotes", {}))).toThrow("No variable reads")
  })
})

describe("the table second", () => {
  const fill = async (
    rows: LakeRow[],
    from = MIDNIGHT,
    until = MIDNIGHT + DAY_MS
  ) => {
    const table: TableRow[] = []
    const result = await fillSecondTable(rows, {
      registry,
      from,
      until,
      tallies: [],
      write: (one) => void table.push(one),
    })
    return { table, ...result }
  }

  it("holds the days it was asked for, with the evening before to warm up", async () => {
    const from = MIDNIGHT - 120_000
    const events = madeUpMarket({ seed: 3, from, seconds: 240 })
    const { table, tallies, rows } = await fill(rowsOf(linesOf(events, from)))
    expect(rows).toBe(table.length)
    const first = table.find(({ ticker }) => ticker === TICKER)
    expect(first?.recv_ns).toBe(`${MIDNIGHT + 1_000}000000`)
    // It looks back over midnight.
    expect(first?.buy_orders_per_s_60s_v1_raw).toEqual(expect.any(Number))
    expect(tallies.map(({ asset, day }) => [asset, day * DAY_MS])).toEqual(
      expect.arrayContaining([
        ["KXTEST15M", MIDNIGHT],
        ["TESTI", MIDNIGHT],
      ])
    )
    expect(tallies).toHaveLength(2)
  })

  it("counts the same for usual, two days at once or one after the other", async () => {
    const from = MIDNIGHT - 120_000
    const rows = rowsOf(
      linesOf(madeUpMarket({ seed: 4, from, seconds: 240 }), from)
    )
    const [before, after] = [MIDNIGHT - DAY_MS, MIDNIGHT + DAY_MS]
    const both = await fill(rows, before, after)
    const one = await fill(rows, before, MIDNIGHT)
    const other = await fill(rows, MIDNIGHT, after)
    const inOrder = (tallies: typeof both.tallies) =>
      tallies.toSorted(
        (a, b) => a.day - b.day || a.asset.localeCompare(b.asset)
      )
    expect(both.tallies).toHaveLength(4)
    expect(inOrder([...one.tallies, ...other.tallies])).toEqual(
      inOrder(both.tallies)
    )
  })

  it("has no row of a market after its close, also when the hour or the day goes on", async () => {
    const close = closeOf(TICKER) ?? 0
    const from = close - 60_000
    const rows = rowsOf(
      linesOf(madeUpMarket({ seed: 5, from, seconds: 120 }), from)
    )
    const { table } = await fill(rows)
    const last = (name: string) =>
      table.findLast(({ ticker }) => ticker === name)?.ts_ms
    expect(last(TICKER)).toBe(String(close))
    // The index goes on, and its numbers age.
    expect(Number(last("TESTI"))).toBeGreaterThan(close + 60_000)
  })

  it("comes from whole days and sorted rows only", async () => {
    await expect(fill([], MIDNIGHT + 1)).rejects.toThrow("Fill whole UTC days")
    await expect(
      fill([change(), change({ recv_ns: "1893585600000000000" })])
    ).rejects.toThrow("not sorted by recv_ns")
  })

  it("says of every column what it means and how old its inputs are", () => {
    const columns = describeColumns(registry)
    expect(columns).toHaveLength(registry.variables.length)
    for (const { ageSeconds, meaning, raw } of columns) {
      expect(Object.keys(ageSeconds)).not.toEqual([])
      expect(meaning).not.toBe("")
      expect(raw).not.toBe("")
    }
  })
})
