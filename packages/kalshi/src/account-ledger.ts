/**
 * The whole ledger of the account at Kalshi, for a statement: every fill and settlement
 * that there ever was, and the money that came in and went out. Every request is a GET.
 *
 * `account-record.ts` reads what a check of the books needs, from a moment on. This reads
 * from the first day on, and so from both of Kalshi's addresses: what is older than some
 * weeks is at `/historical/...`, and the two may overlap.
 *
 * Kalshi's documents, as read on 2 January 2027: `portfolio/get-deposits`,
 * `portfolio/get-withdrawals`, `portfolio/get-credit-history`, `portfolio/get-fills`,
 * `portfolio/get-settlements`, `historical/get-historical-fills`.
 */
import type { Micros } from "@ktrader/core"
import type { Settlement } from "@ktrader/core/records/books-check"

import { settlementFrom } from "./account-record"
import type { AccountFill, ReadOnlyRest } from "./account-record"
import { fillReportFrom, orderNameFrom, subaccountOf } from "./order-wire"
import type { OrderName } from "./order-wire"
import {
  optional,
  readMoney,
  readNumber,
  readSeconds,
  readText,
  readTime,
} from "./wire"
import type { Row } from "./wire"

/** Where Kalshi keeps what is new, and where what is older than some weeks. */
const NEW_AND_OLD = ["/portfolio", "/historical"] as const

/** Both addresses, and each row once. */
async function readEver<T>(
  rest: ReadOnlyRest,
  {
    list,
    from,
    idOf,
  }: {
    list: "fills" | "orders"
    from: (row: Row) => T
    idOf: (item: T) => string
  },
  { fromTs, signal }: { fromTs?: number; signal?: AbortSignal }
): Promise<T[]> {
  const found = new Map<string, T>()
  const min_ts = fromTs === undefined ? undefined : Math.floor(fromTs / 1_000)
  for (const home of NEW_AND_OLD)
    for (const row of await rest.list(`${home}/${list}`, list, {
      query: { limit: 1_000, min_ts },
      signal,
    })) {
      const item = from(row)
      found.set(idOf(item), item)
    }
  return [...found.values()]
}

/** Every fill of the account, on all exchanges and subaccounts that the key may see. */
export const readFillsEver = (
  rest: ReadOnlyRest,
  signal?: AbortSignal
): Promise<AccountFill[]> =>
  readEver(
    rest,
    {
      list: "fills",
      from: (row): AccountFill => ({
        ...fillReportFrom(row),
        subaccount: subaccountOf(row),
      }),
      idOf: ({ id }) => id,
    },
    { signal }
  )

/**
 * Both names of every order that the account placed from `fromTs` on, also of those that
 * never traded. One that was placed by hand has no name of its owner's.
 */
export const readOrderNamesEver = (
  rest: ReadOnlyRest,
  fromTs: number,
  signal?: AbortSignal
): Promise<OrderName[]> =>
  readEver(
    rest,
    { list: "orders", from: orderNameFrom, idOf: (name) => name.orderId },
    { fromTs, signal }
  )

/** A settlement with what Kalshi took for it, which is nothing on most markets. */
export type PaidSettlement = Settlement & { fee: Micros }

/**
 * What every market paid that the account held to the end. Kalshi moves old ones to a list
 * of another form (`/historical/positions`), which is not read: the statement works the
 * payment of those out of the fills and the market's result.
 */
export async function readSettlementsEver(
  rest: ReadOnlyRest,
  signal?: AbortSignal
): Promise<PaidSettlement[]> {
  const rows = await rest.list("/portfolio/settlements", "settlements", {
    query: { limit: 1_000 },
    signal,
  })
  return rows.map((row) => ({
    ...settlementFrom(row),
    fee: optional(readMoney, row, "fee_cost") ?? 0,
  }))
}

/** How far a payment got. `returned` is a deposit that the bank took back. */
export type TransferStatus = "pending" | "applied" | "failed" | "returned"

/** Money paid in or taken out. */
export interface Transfer {
  id: string
  kind: "deposit" | "withdrawal"
  status: TransferStatus
  /** Kalshi's word for the way: "ach", "wire", "crypto", "debit" and others. */
  method: string
  /** Above zero. */
  amount: Micros
  fee: Micros
  /** When it was asked for. */
  ts: number
  /** When it was done or refused. Null while it waits. */
  finalizedTs: number | null
}

const CENT_IN_MICROS = 10_000

const STATUSES: readonly string[] = ["pending", "applied", "failed", "returned"]

/** A status that Kalshi adds later reads as waiting: nothing is counted that is not known to be done. */
const statusOf = (word: string): TransferStatus =>
  STATUSES.includes(word) ? (word as TransferStatus) : "pending"

const transferFrom =
  (kind: Transfer["kind"]) =>
  (row: Row): Transfer => ({
    id: readText(row, "id"),
    kind,
    status: statusOf(readText(row, "status")),
    method: optional(readText, row, "type") ?? "",
    amount: readNumber(row, "amount_cents") * CENT_IN_MICROS,
    fee: (optional(readNumber, row, "fee_cents") ?? 0) * CENT_IN_MICROS,
    ts: readSeconds(row, "created_ts"),
    finalizedTs: optional(readSeconds, row, "finalized_ts"),
  })

/** The most rows that Kalshi gives of these two lists at once. */
const TRANSFERS_AT_ONCE = 500

/** Every deposit and withdrawal of the account, in no order. */
export async function readTransfers(
  rest: ReadOnlyRest,
  signal?: AbortSignal
): Promise<Transfer[]> {
  const query = { limit: TRANSFERS_AT_ONCE }
  const deposits = await rest.list("/portfolio/deposits", "deposits", {
    ...{ query, signal },
  })
  const withdrawals = await rest.list("/portfolio/withdrawals", "withdrawals", {
    ...{ query, signal },
  })
  return [
    ...deposits.map(transferFrom("deposit")),
    ...withdrawals.map(transferFrom("withdrawal")),
  ]
}

/** Money that Kalshi gave the account: a bonus, a refund, a correction. */
export interface Credit {
  id: string
  /** Kalshi's word for the kind, and its reason in words. Empty when it gives none. */
  type: string
  reason: string
  isApplied: boolean
  amount: Micros
  ts: number
}

/** Every credit of the account. */
export async function readCredits(
  rest: ReadOnlyRest,
  signal?: AbortSignal
): Promise<Credit[]> {
  const rows = await rest.list("/portfolio/credit_history", "credits", {
    query: { limit: 1_000 },
    signal,
  })
  return rows.map((row) => ({
    id: readText(row, "credit_id"),
    type: optional(readText, row, "type") ?? "",
    reason: optional(readText, row, "reason") ?? "",
    isApplied: readText(row, "status") === "applied",
    amount: readMoney(row, "amount_dollars"),
    ts: readTime(row, "created_time"),
  }))
}
