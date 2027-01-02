/** What the owner paid when they bought by hand, in one document beside those of the bot. Only the web app writes it. */
import {
  type OwnTrade,
  withoutOwnTrade,
  withOwnTrade,
} from "@ktrader/core/records/own-trades"

import type { DocumentStore } from "./blob"
import { isId, isMoment, isPrice, listOf, oneOf, shape } from "./check"
import { type JsonDocument, jsonDocument, updateDocument } from "./documents"
import { tenantFolder } from "./tenant-documents"
import type { Viewer } from "./viewer"

interface OwnTradeFile {
  /** Oldest first. */
  trades: OwnTrade[]
}

const isFile = shape<OwnTradeFile>({
  trades: listOf(
    shape<OwnTrade>({
      ticker: isId,
      side: oneOf({ yes: true, no: true }),
      price: isPrice,
      ts: isMoment,
    })
  ),
})

const documentOf = (viewer: Viewer): JsonDocument<OwnTradeFile> =>
  jsonDocument(`${tenantFolder("bot", viewer)}own-trades.json`, (saved) =>
    isFile(saved) ? saved : null
  )

/** Oldest first. Null when the document is there and cannot be read. */
export async function readOwnTrades(
  store: DocumentStore,
  viewer: Viewer
): Promise<OwnTrade[] | null> {
  const { value, etag } = await documentOf(viewer).load(store)
  if (value !== null) return value.trades
  return etag === null ? [] : null
}

/**
 * Writes down one price, or takes it away when `price` is null. Answers with the
 * new list, or with null when the document cannot be read: it is then left alone,
 * because writing would lose what it holds.
 */
export async function saveOwnTrade(
  store: DocumentStore,
  viewer: Viewer,
  { price, ...trade }: Omit<OwnTrade, "price"> & { price: number | null }
): Promise<OwnTrade[] | null> {
  let trades = await readOwnTrades(store, viewer)
  if (trades === null) return null
  await updateDocument(store, documentOf(viewer), (saved) => {
    const before = saved?.trades ?? []
    trades =
      price === null
        ? withoutOwnTrade(before, trade)
        : withOwnTrade(before, { ...trade, price })
    return { trades }
  })
  return trades
}
