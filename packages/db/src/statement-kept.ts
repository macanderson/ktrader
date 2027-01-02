/**
 * The history of a tenant's account at the exchange, kept for its statements:
 * `statements/<tenant>/money.json` has the payments, the results, what the cash was at each
 * reading and what somebody entered by hand, and `statements/<tenant>/fills/<month>.json` the
 * fills of a month in UTC.
 *
 * The exchange takes old rows out of its lists, so nothing that was read once is lost here: a
 * reading adds rows and brings a newer state of those it has, and never removes one. Only a
 * row that was entered by hand can be taken back.
 */
import { isEnding } from "@ktrader/core"
import type {
  CashLook,
  LedgerFill,
  LedgerSettlement,
  LedgerTransfer,
  MarketEnd,
  PlacedBy,
  TransferKind,
  TransferSource,
  TransferState,
} from "@ktrader/core/records/statement-cash"

import type { DocumentStore } from "./blob"
import {
  isAmount,
  isBoolean,
  isId,
  isInteger,
  isMoment,
  isPrice,
  isText,
  listOf,
  oneOf,
  orMissing,
  orNull,
  recordOf,
  shape,
} from "./check"
import { jsonDocument, updateDocument } from "./documents"
import type { JsonDocument } from "./documents"
import { tenantFolder } from "./tenant-documents"
import type { Viewer } from "./viewer"

/** A fill as the exchange told it, with the name that a program gave its order. */
export type KeptFill = Omit<LedgerFill, "bot" | "strategy"> & {
  /** Null for an order without one: it was placed by hand. */
  clientId: string | null
}

export interface KeptMoney {
  settlements: LedgerSettlement[]
  /** What the exchange lists. */
  transfers: LedgerTransfer[]
  /** What was entered by hand or imported, because the exchange lists it nowhere. */
  entered: LedgerTransfer[]
  looks: CashLook[]
  /** How the markets ended that no settlement names, by ticker. A result never changes. */
  ends: Record<string, MarketEnd>
  /** When the exchange was read last. 0 before the first time. */
  readTs: number
}

export interface KeptHistory extends KeptMoney {
  fills: KeptFill[]
}

const NO_MONEY: KeptMoney = {
  ...{ settlements: [], transfers: [], entered: [], looks: [] },
  ...{ ends: {}, readTs: 0 },
}

const isPlacedBy = oneOf<PlacedBy>({ bot: true, manual: true })
const isTransfer = shape<LedgerTransfer>({
  id: isId,
  kind: oneOf<TransferKind>({
    ...{ deposit: true, withdrawal: true, credit: true, interest: true },
    ...{ move: true, start: true },
  }),
  ts: isMoment,
  // A correction can take money away.
  amount: isInteger,
  fee: isInteger,
  method: isText,
  state: oneOf<TransferState>({
    ...{ done: true, waiting: true, failed: true, returned: true },
  }),
  way: orMissing(oneOf<"in" | "out">({ in: true, out: true })),
  source: orMissing(
    oneOf<TransferSource>({ exchange: true, entered: true, worked_out: true })
  ),
})
const isMoney = shape<KeptMoney>({
  settlements: listOf(
    shape<LedgerSettlement>({
      ticker: isId,
      ts: isMoment,
      result: orNull(isEnding),
      paid: orNull(isInteger),
    })
  ),
  transfers: listOf(isTransfer),
  entered: listOf(isTransfer),
  looks: listOf(shape<CashLook>({ ts: isMoment, cash: isInteger })),
  ends: recordOf(shape<MarketEnd>({ result: orNull(isEnding), ts: isMoment })),
  readTs: isMoment,
})
const isFills = listOf(
  shape<KeptFill>({
    id: isId,
    orderId: isId,
    ticker: isId,
    book: oneOf<KeptFill["book"]>({ bid: true, ask: true }),
    price: isPrice,
    qty: isAmount,
    fee: isInteger,
    maker: isBoolean,
    ts: isMoment,
    subaccount: orNull(isInteger),
    by: orNull(isPlacedBy),
    clientId: orNull(isText),
  })
)

const moneyOf = (viewer: Viewer): JsonDocument<KeptMoney> =>
  jsonDocument(`${tenantFolder("statements", viewer)}money.json`, (saved) =>
    isMoney(saved) ? saved : null
  )
const fillsFolder = (viewer: Viewer): string =>
  `${tenantFolder("statements", viewer)}fills/`
const fillsOf = (name: string): JsonDocument<KeptFill[]> =>
  jsonDocument(name, (saved) => (isFills(saved) ? saved : null))

const monthOf = (ts: number): string => new Date(ts).toISOString().slice(0, 7)

/** What is kept cannot be read. Nothing is written over it, so that nobody loses what it held. */
export class KeptHistoryError extends Error {
  override readonly name = "KeptHistoryError"
}
const damaged = (): never => {
  throw new KeptHistoryError("The saved history of the account is damaged.")
}

/** All that is kept. Empty for a tenant whose account was never read. */
export async function readKeptHistory(
  store: DocumentStore,
  viewer: Viewer
): Promise<KeptHistory> {
  const { value, etag } = await moneyOf(viewer).load(store)
  if (value === null && etag !== null) damaged()
  const names: string[] = []
  let next: string | null = null
  do {
    const page = await store.list(fillsFolder(viewer), next)
    names.push(...page.documents.map(({ name }) => name))
    next = page.next
  } while (next !== null)
  const months = await Promise.all(
    names.map(
      async (name) => (await fillsOf(name).load(store)).value ?? damaged()
    )
  )
  return { ...(value ?? NO_MONEY), fills: months.flat() }
}

const byId = <T extends { id: string }>(
  saved: readonly T[],
  fresh: readonly T[]
): T[] => [
  ...new Map([...saved, ...fresh].map((one) => [one.id, one])).values(),
]

/** A market can have a row for each subaccount, so the rows of a market are replaced together. */
function settlementsOf(
  saved: readonly LedgerSettlement[],
  fresh: readonly LedgerSettlement[]
): LedgerSettlement[] {
  const again = new Set(fresh.map(({ ticker }) => ticker))
  return [...saved.filter(({ ticker }) => !again.has(ticker)), ...fresh]
}

/** Of readings in a row that found the same cash, the first and the last say it all. */
export const thinned = (looks: readonly CashLook[]): CashLook[] =>
  [...looks]
    .sort((a, b) => a.ts - b.ts)
    .filter(
      ({ cash }, at, all) =>
        all[at - 1]?.cash !== cash || all[at + 1]?.cash !== cash
    )

/** What one reading of the exchange found. `fills` can be the newest alone. */
export interface FreshHistory {
  fills: readonly KeptFill[]
  settlements: readonly LedgerSettlement[]
  transfers: readonly LedgerTransfer[]
  look: CashLook | null
  ends: Readonly<Record<string, MarketEnd>>
  readTs: number
}

const moneyWith = (
  { settlements, transfers, entered, looks, ends, readTs }: KeptMoney,
  fresh: FreshHistory
): KeptMoney => ({
  settlements: settlementsOf(settlements, fresh.settlements),
  transfers: byId(transfers, fresh.transfers),
  entered,
  looks: thinned([...looks, ...(fresh.look ? [fresh.look] : [])]),
  ends: { ...ends, ...fresh.ends },
  readTs: Math.max(readTs, fresh.readTs),
})

/** What is kept and a reading together, as `keepHistory` saves it. */
export const joined = (
  kept: KeptHistory,
  fresh: FreshHistory
): KeptHistory => ({
  ...moneyWith(kept, fresh),
  fills: byId(kept.fills, fresh.fills),
})

/** Adds a reading to what is kept. */
export async function keepHistory(
  store: DocumentStore,
  viewer: Viewer,
  fresh: FreshHistory
): Promise<void> {
  const months = new Map<string, KeptFill[]>()
  for (const fill of fresh.fills) {
    const month = monthOf(fill.ts)
    months.set(month, [...(months.get(month) ?? []), fill])
  }
  // The next reading asks from the newest kept fill on. A save that breaks off after a newer
  // month would lose the older ones for good, so the oldest goes first.
  for (const [month, fills] of [...months].sort(([a], [b]) => (a < b ? -1 : 1)))
    await updateDocument(
      store,
      fillsOf(`${fillsFolder(viewer)}${month}.json`),
      (saved, isDamaged) => {
        if (isDamaged) return damaged()
        const next = byId(saved ?? [], fills)
        return JSON.stringify(next) === JSON.stringify(saved) ? null : next
      }
    )
  await updateDocument(store, moneyOf(viewer), (saved, isDamaged) => {
    if (isDamaged) return damaged()
    return moneyWith(saved ?? NO_MONEY, fresh)
  })
}

/** Adds lines that somebody entered, or takes one back. One with the id of another replaces it. */
export const changeEntered = (
  store: DocumentStore,
  viewer: Viewer,
  change: (entered: readonly LedgerTransfer[]) => LedgerTransfer[]
): Promise<void> =>
  updateDocument(store, moneyOf(viewer), (saved, isDamaged) => {
    if (isDamaged) return damaged()
    const money = saved ?? NO_MONEY
    return { ...money, entered: change(money.entered) }
  })
