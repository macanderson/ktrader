import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Seal } from "@ktrader/core/factory/sealed"
import { memoryStore } from "@ktrader/db"
import { unpackBars } from "@ktrader/db/bars"
import { describe, expect, it } from "vitest"

import { backtestHistory } from "../jobs/backtest-history"
import { saveDays } from "./save-days"

const MINUTE = 60_000
const WINDOW = 15 * MINUTE
const START = Date.UTC(2026, 0, 5)
const flat = (value: number): number[] =>
  Array.from({ length: 15 }, () => value)

/** Windows of a made-up series, one after the other, across a midnight. */
const windows = Array.from({ length: 100 }, (_, n) => ({
  ticker: `KXBTC15M-MADE${n.toString()}`,
  kind: "updown",
  openTs: START + n * WINDOW,
  closeTs: START + (n + 1) * WINDOW,
  floorStrike: 90_000,
  capStrike: null,
  result: n % 2 === 0 ? "yes" : "no",
  stepMs: MINUTE,
  ...{
    bid: flat(4_900),
    ask: flat(5_100),
    low: flat(4_900),
    high: flat(5_100),
  },
  index: flat(90_000),
}))

function fileOf(rows: readonly unknown[]): string {
  const path = join(mkdtempSync(join(tmpdir(), "days-")), "markets.jsonl")
  writeFileSync(path, rows.map((row) => `${JSON.stringify(row)}\n`).join(""))
  return path
}
const settings = (rows: readonly unknown[], seals: readonly Seal[] = []) => ({
  id: "made",
  markets: fileOf(rows),
  source: "made up",
  seals,
  hasRun: [],
})

describe("days from a file", () => {
  it("come back through the one reader as they were, and without odds that nobody knows", async () => {
    const store = memoryStore()
    // The order of the file does not matter.
    expect(await saveDays(store, settings([...windows].reverse()))).toBe(100)
    const history = backtestHistory(store, "agent")
    const whole = (await history.dataset("made"))?.whole
    expect(whole?.shards).toHaveLength(2)
    const back = []
    for (const shard of whole?.shards ?? []) {
      const body = whole && (await history.day(whole, shard))
      if (body) back.push(...unpackBars(body))
    }
    expect(back.map(({ ticker }) => ticker)).toEqual(
      windows.map(({ ticker }) => ticker)
    )
    expect([...(back[3]?.ask ?? [])]).toEqual(windows[3]?.ask)
    expect([...(back[3]?.odds ?? [])]).toEqual(flat(0))
  })

  it("are refused whole when one of them is sealed, of another series or cut short", async () => {
    const store = memoryStore()
    const seal: Seal = {
      series: ["KXBTC15M"],
      from: START + 99 * WINDOW,
      countsFrom: null,
      test: "made",
    }
    await expect(saveDays(store, settings(windows, [seal]))).rejects.toThrow(
      "sealed"
    )
    const [first, ...rest] = windows
    await expect(
      saveDays(
        store,
        settings([{ ...first, ticker: "KXETH15M-MADE0" }, ...rest])
      )
    ).rejects.toThrow("one series")
    await expect(
      saveDays(store, settings([{ ...first, bid: [1] }, ...rest]))
    ).rejects.toThrow("15 bars")
    expect(await backtestHistory(store, "agent").dataset("made")).toBeNull()
  })
})
