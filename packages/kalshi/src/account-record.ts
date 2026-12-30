/**
 * What the account at Kalshi did, read back to check ktrader's books against it.
 * Every request here is a GET. Safe in the browser, and like `rest.ts` it holds no key.
 *
 * It reads one subaccount on all of Kalshi's exchanges at once, because a bot can have
 * moved from one to another. Kalshi keeps in these lists what is not older than some
 * weeks, and has another address for the rest.
 */
import { endingAt } from "@ktrader/core"
import type { Ending, Micros, Qty } from "@ktrader/core"
import type { Settlement } from "@ktrader/core/records/books-check"

import { fillReportFrom, orderNameFrom } from "./order-wire"
import type { FillReport, OrderName } from "./order-wire"
import type { KalshiRest } from "./rest"
import {
  optional,
  readMoney,
  readNumber,
  readPrice,
  readQty,
  readText,
  readTime,
} from "./wire"
import type { Row } from "./wire"

/** The two ways of reading. `send`, which can also change something, is left out on purpose. */
export type ReadOnlyRest = Pick<KalshiRest, "read" | "list">

export interface AccountRange {
  /** 0 is the main account. */
  subaccount: number
  fromTs: number
  signal?: AbortSignal
}

const queryOf = ({ subaccount, fromTs }: AccountRange) => ({
  subaccount,
  limit: 1_000,
  min_ts: Math.floor(fromTs / 1_000),
})

/** Every fill from `fromTs` on. Kalshi names the order and not our own id for it. */
export async function readFills(
  rest: ReadOnlyRest,
  range: AccountRange
): Promise<FillReport[]> {
  const rows = await rest.list("/portfolio/fills", "fills", {
    query: queryOf(range),
    signal: range.signal,
  })
  return rows.map(fillReportFrom)
}

/** Both names of every order that was placed from `fromTs` on. */
export async function readOrderNames(
  rest: ReadOnlyRest,
  range: AccountRange
): Promise<OrderName[]> {
  const rows = await rest.list("/portfolio/orders", "orders", {
    query: queryOf(range),
    signal: range.signal,
  })
  return rows.map(orderNameFrom)
}

/** What every market paid that was settled from `fromTs` on. */
export async function readSettlements(
  rest: ReadOnlyRest,
  range: AccountRange
): Promise<Settlement[]> {
  const rows = await rest.list("/portfolio/settlements", "settlements", {
    query: queryOf(range),
    signal: range.signal,
  })
  return rows.map(settlementFrom)
}

/** The cash of the subaccount on one of Kalshi's exchanges. */
export async function readCash(
  rest: ReadOnlyRest,
  { subaccount, shard }: { subaccount: number; shard: number },
  signal?: AbortSignal
): Promise<Micros> {
  const body = await rest.read("/portfolio/balance", {
    query: { subaccount, exchange_index: shard },
    signal,
  })
  return readMoney(body, "balance_dollars")
}

export const settlementFrom = (row: Row): Settlement => ({
  ticker: readText(row, "ticker"),
  ts: readTime(row, "settled_time"),
  result: resultOf(row),
  held: heldOf(row),
  paid: paidOf(row),
})

function resultOf(row: Row): Ending | null {
  const word = optional(readText, row, "market_result")
  if (word === "yes" || word === "no") return word
  const value = optional(readPrice, row, "value_dollars")
  return value === null ? null : endingAt(value)
}

/** Kalshi counts both sides of a market. With some of each it does not document whether they were set off against each other. */
function heldOf(row: Row): Qty | null {
  const yes = readQty(row, "yes_count_fp")
  const no = readQty(row, "no_count_fp")
  return yes !== 0 && no !== 0 ? null : yes - no
}

/** The amount in dollars is exact. Kalshi may leave it out, and the older one is in whole cents. */
function paidOf(row: Row): Micros | null {
  const exact = optional(readMoney, row, "revenue_dollars")
  if (exact !== null) return exact
  const cents = optional(readNumber, row, "revenue")
  return cents === null ? null : Math.round(cents * 10_000)
}
