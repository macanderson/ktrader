import { describe, expect, it } from "vitest"

import type { MarketName } from "@ktrader/ui/lib/contract"
import {
  BACKTEST_WORDS,
  callWord,
  contractName,
  levelName,
  NO_TRADE_WORDS,
  STOP_WORDS,
} from "@ktrader/ui/lib/words"

const all = [NO_TRADE_WORDS, STOP_WORDS, BACKTEST_WORDS].flatMap((group) =>
  Object.entries(group)
)

describe("reasons in words", () => {
  it.each(all)("%s reads like a sentence, not a code", (code, words) => {
    expect(words.title).toMatch(/^[A-Z][^_.]*$/)
    expect(words.detail).toMatch(/^[A-Zk].*\.$/)
    expect(words.title.length).toBeLessThanOrEqual(30)
    expect(words.detail).not.toContain(code)
    expect(words.title + words.detail).not.toMatch(/[—_]/)
  })

  it("never uses the same heading for two reasons of one kind", () => {
    for (const group of [NO_TRADE_WORDS, STOP_WORDS, BACKTEST_WORDS]) {
      const titles = Object.values(group).map((words) => words.title)
      expect(new Set(titles).size).toBe(titles.length)
    }
  })
})

describe("the call word", () => {
  it("is up or down only for the 15-minute contract", () => {
    expect(callWord("updown", "yes")).toBe("UP")
    expect(callWord("updown", "no")).toBe("DOWN")
    expect(callWord("above", "yes")).toBe("YES")
    expect(callWord("range", "no")).toBe("NO")
  })
})

describe("the name of a contract", () => {
  /** 9 December 2026, 2:15 PM in New York. */
  const OPEN = Date.UTC(2026, 11, 9, 19, 15)
  const market = (over: Partial<MarketName>): MarketName => ({
    ticker: "SAMPLE",
    kind: "above",
    title: "",
    label: "$50,300 or above",
    openTs: OPEN,
    closeTs: OPEN + 45 * 60_000,
    floorStrike: 50_300,
    capStrike: null,
    ...over,
  })

  it("is its window, its level or its range", () => {
    const window = { kind: "updown", closeTs: OPEN + 15 * 60_000 } as const
    expect(contractName(market(window))).toBe("2:15 – 2:30 PM")
    expect(contractName(market({}))).toBe("3 PM above $50,300")
    const range = market({
      kind: "range",
      floorStrike: 50_100,
      capStrike: 50_199.99,
    })
    expect(contractName(range)).toBe("3 PM $50,100–50,200")
  })

  it("says so when a range is open at one end", () => {
    const range = { kind: "range", capStrike: null } as const
    expect(levelName(market(range))).toBe("$50,300 or more")
    expect(
      levelName(market({ ...range, floorStrike: null, capStrike: 49_399.99 }))
    ).toBe("under $49,400")
  })

  it("falls back to Kalshi's own words when the strike is not known", () => {
    expect(levelName(market({ floorStrike: null }))).toBe("$50,300 or above")
    expect(contractName(market({ kind: "other", label: "Something" }))).toBe(
      "Something"
    )
  })
})
