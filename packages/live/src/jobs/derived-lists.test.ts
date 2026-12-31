/**
 * What the jobs keep and learn from follows from the rows of `series-rows.ts` alone. This
 * writes today's lists out, so that a change of the rows' form that adds or drops a
 * series is seen. A new row changes them too: then add it here.
 */
import { expect, it } from "vitest"

import { PAST_SERIES } from "../bars"
import { ARCHIVE_SERIES } from "./archive"
import { DATASETS } from "./history"
import { NIGHTLY_COINS } from "./nights"

/** Every up-or-down series but Bitcoin's. */
const OTHERS = [
  "KXETH15M",
  "KXSOL15M",
  "KXXRP15M",
  "KXDOGE15M",
  "KXHYPE15M",
  "KXBNB15M",
  "KXZEC15M",
  "KXNEAR15M",
]

it("the series that are learned from, the datasets, the archive and the nights are those of the rows", () => {
  expect(PAST_SERIES).toEqual(["KXBTC15M", "KXBTCD", ...OTHERS])
  expect(DATASETS.map(({ id, series }) => [id, series])).toEqual([
    ["btc-15m", "KXBTC15M"],
    ["btc-hourly", "KXBTCD"],
    ...OTHERS.map((series) => [
      `${series.slice(2, -3).toLowerCase()}-15m`,
      series,
    ]),
  ])
  expect(ARCHIVE_SERIES).toEqual([
    "KXBTC15M",
    "KXBTCD",
    "KXBTC",
    ...OTHERS,
    "KXETHD",
    "KXSOLD",
    "KXXRPD",
    "KXDOGED",
    "KXHYPED",
    "KXBNBD",
    "KXCRYPTOLEAD15M",
  ])
  expect(NIGHTLY_COINS.map(({ id }) => id)).toEqual([
    "BTC",
    "ETH",
    "SOL",
    "XRP",
    "DOGE",
    "HYPE",
    "BNB",
  ])
})
