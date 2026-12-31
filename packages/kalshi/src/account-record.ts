/**
 * What the account at Kalshi did, read back to check ktrader's books against it.
 * Every request here is a GET. Safe in the browser, and like `rest.ts` it holds no key.
 *
 * It reads all of Kalshi's exchanges at once, and all subaccounts when a request names
 * none, because a bot can have moved from one to another. A key that is locked to one
 * subaccount is shown that one alone, without a word about the others: ask
 * `readAllCash`. Kalshi keeps in these lists what is not older than some weeks,
 * and has another address for the rest.
 */
import { endingAt } from "@ktrader/core"
import type { Ending, Micros, Position, Qty } from "@ktrader/core"
import type { Settlement } from "@ktrader/core/records/books-check"

import {
  fillReportFrom,
  orderNameFrom,
  positionFrom,
  subaccountOf,
} from "./order-wire"
import type { FillReport, OrderName } from "./order-wire"
import type { KalshiRest } from "./rest"
import {
  optional,
  readMoney,
  readNumber,
  readPrice,
  readQty,
  readRows,
  readText,
  readTime,
} from "./wire"
import type { Row } from "./wire"

/** The two ways of reading. `send`, which can also change something, is left out on purpose. */
export type ReadOnlyRest = Pick<KalshiRest, "read" | "list">

/** A fill with the subaccount that it is in. Null when Kalshi does not say. */
export type AccountFill = FillReport & { subaccount: number | null }

const accountFillFrom = (row: Row): AccountFill => ({
  ...fillReportFrom(row),
  subaccount: subaccountOf(row),
})

export interface AccountRange {
  /** 0 is the main account. Left out, it is about every one that the key may see. */
  subaccount?: number
  fromTs: number
  signal?: AbortSignal
}

const placeOf = ({ subaccount }: Pick<AccountRange, "subaccount">) =>
  subaccount === undefined ? {} : { subaccount }

const queryOf = ({ fromTs, ...range }: AccountRange) => ({
  ...placeOf(range),
  limit: 1_000,
  min_ts: Math.floor(fromTs / 1_000),
})

/** Every fill from `fromTs` on. Kalshi names the order and not our own id for it. */
export async function readFills(
  rest: ReadOnlyRest,
  range: AccountRange
): Promise<AccountFill[]> {
  const rows = await rest.list("/portfolio/fills", "fills", {
    query: queryOf(range),
    signal: range.signal,
  })
  return rows.map(accountFillFrom)
}

/** The most markets that Kalshi takes in one request for fills. */
const MARKETS_AT_ONCE = 100

/**
 * Every fill that there ever was on these markets, of whichever age: what is older than
 * some weeks has another address, and the two may overlap.
 */
export async function readFillsOn(
  rest: ReadOnlyRest,
  { signal, ...place }: Omit<AccountRange, "fromTs">,
  tickers: readonly string[]
): Promise<AccountFill[]> {
  const fills = new Map<string, AccountFill>()
  for (let at = 0; at < tickers.length; at += MARKETS_AT_ONCE) {
    const ticker = tickers.slice(at, at + MARKETS_AT_ONCE).join(",")
    for (const path of ["/portfolio/fills", "/historical/fills"])
      for (const row of await rest.list(path, "fills", {
        query: { ...placeOf(place), limit: 1_000, ticker },
        signal,
      })) {
        const fill = accountFillFrom(row)
        fills.set(fill.id, fill)
      }
  }
  return [...fills.values()]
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

/** A subaccount on one of Kalshi's exchanges. */
export interface AccountPlace {
  subaccount: number
  shard: number
}

/** What the subaccount holds there on markets that have not settled yet. */
export async function readPositions(
  rest: ReadOnlyRest,
  { subaccount, shard }: AccountPlace,
  signal?: AbortSignal
): Promise<Position[]> {
  const rows = await rest.list("/portfolio/positions", "market_positions", {
    query: {
      ...{ subaccount, exchange_index: shard },
      ...{ limit: 1_000, count_filter: "position" },
    },
    signal,
  })
  return rows.map(positionFrom)
}

/** The cash of the subaccount there. */
export async function readCash(
  rest: ReadOnlyRest,
  { subaccount, shard }: AccountPlace,
  signal?: AbortSignal
): Promise<Micros> {
  const body = await rest.read("/portfolio/balance", {
    query: { subaccount, exchange_index: shard },
    signal,
  })
  return readMoney(body, "balance_dollars")
}

export interface PlacedCash extends AccountPlace {
  cash: Micros
}

/**
 * The cash of every subaccount that the key may see, on each exchange that it is on. A key
 * that is locked to one is shown that one alone, and any other always the main one too.
 */
export async function readAllCash(
  rest: ReadOnlyRest,
  signal?: AbortSignal
): Promise<PlacedCash[]> {
  const body = await rest.read("/portfolio/subaccounts/balances", { signal })
  return readRows(body, "subaccount_balances").map((row) => ({
    subaccount: readNumber(row, "subaccount_number"),
    shard: readNumber(row, "exchange_index"),
    cash: readMoney(row, "balance"),
  }))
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
