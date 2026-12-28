/**
 * A finished window with many trades, read through the jobs' real client at the
 * pace it really keeps. Runs under fake timers. Undo it with `vi.unstubAllGlobals`.
 */
import type { Print } from "@ktrader/core"
import { parseMarket } from "@ktrader/kalshi/tickers"
import { vi } from "vitest"

import { tradeRow } from "../../testing/fake-kalshi"
import { quickRest } from "../kalshi"
import type { ResultsRest } from "../results"
import { fakeMarket } from "./market"

/** What fits into one of Kalshi's answers. */
const PAGE = 1_000
const LENGTH = 15 * 60_000

export function busyTape(
  ticker: string,
  pages: number
): {
  rest: ResultsRest
  /** The pages of the tape that were asked for, by number, in order. */
  asked: number[]
} {
  const count = pages * PAGE
  const openTs = (parseMarket(ticker)?.closeTs ?? 0) - LENGTH
  const newestFirst = Array.from({ length: count }, (_, i): Print => {
    const n = count - 1 - i
    return {
      id: `busy-${n}`,
      ticker,
      ts: openTs + Math.floor((n * LENGTH) / count),
      price: 5_000,
      qty: 100,
      taker: n % 2 === 0 ? "yes" : "no",
      block: false,
    }
  })
  const asked: number[] = []
  vi.stubGlobal("fetch", (input: URL | string) => {
    const url = new URL(input)
    if (!url.pathname.endsWith("/markets/trades"))
      return Promise.reject(new Error(`Not made up: ${url.pathname}`))
    const page = Number(url.searchParams.get("cursor") ?? 0)
    asked.push(page)
    return Promise.resolve(
      Response.json({
        trades: newestFirst.slice(page * PAGE, (page + 1) * PAGE).map(tradeRow),
        cursor: page + 1 < pages ? String(page + 1) : "",
      })
    )
  })
  const { event } = fakeMarket().rest
  return { rest: Object.assign(quickRest(), { event }), asked }
}
