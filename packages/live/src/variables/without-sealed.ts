/**
 * Lake rows without those of sealed markets (`../jobs/seal.ts`). The `variables` command reads
 * its rows from standard input and cannot tell who runs it, so it counts as an agent. It goes
 * by the market's own close and not by the day of the row: a recorded row is always the past.
 */
import { closeOf } from "@ktrader/kalshi/tickers"
import { seriesOf } from "@ktrader/kalshi/coins"

import { type Caller, sealedAfter } from "../jobs/seal"
import type { LakeRow } from "./lake-events"

/** The names under which the lake's tables have a market. */
const NAMES = ["ticker", "market_ticker", "event_ticker"]

const isSealed = (row: LakeRow, caller: Caller): boolean =>
  NAMES.some((name) => {
    const ticker = row[name]
    if (typeof ticker !== "string") return false
    const sealed = sealedAfter(seriesOf(ticker), caller)
    return sealed < Infinity && (closeOf(ticker) ?? Infinity) > sealed
  })

/** @param leftOut Is called for every row that is left out. */
export async function* withoutSealed(
  rows: AsyncIterable<LakeRow>,
  caller: Caller,
  leftOut: () => void
): AsyncGenerator<LakeRow> {
  for await (const row of rows)
    if (isSealed(row, caller)) leftOut()
    else yield row
}
