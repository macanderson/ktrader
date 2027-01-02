/**
 * Lake rows without those of sealed markets (`../jobs/seal.ts`). The `variables` command reads
 * its rows from standard input and cannot tell who runs it, so it counts as an agent. It goes
 * by the market's own close and not by the day of the row: a recorded row is always the past. A row does not say how long
 * its market was open, so one whose series leaves open whether it is sealed is left out too.
 */
import { closeOf } from "@ktrader/kalshi/tickers"
import { seriesOf } from "@ktrader/kalshi/coins"

import { type Caller, mayBeSealed } from "../jobs/seal"
import type { LakeRow } from "./lake-events"

/** The names under which the lake's tables have a market. */
const NAMES = ["ticker", "market_ticker", "event_ticker"]

const isSealed = (row: LakeRow, caller: Caller): boolean =>
  NAMES.some((name) => {
    const ticker = row[name]
    return (
      typeof ticker === "string" &&
      // A note of the recorder is about a connection and names no market.
      ticker !== "" &&
      mayBeSealed(seriesOf(ticker), closeOf(ticker), caller)
    )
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
