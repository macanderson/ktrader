/**
 * What the capture ledger pays for a signal (`OfferAt` in packages/live/src/capture/day.ts):
 * the best offer in the recorded order book at the moment the order arrived.
 *
 * It asks for no sealed file. An hour that is sealed, that nobody recorded, or whose book is
 * in doubt at that moment gives undefined, and the ledger stays with the minute bars.
 */
import type { Book } from "@ktrader/core"
import { bestOffer } from "@ktrader/core/rules/side"
import { seriesOf } from "@ktrader/kalshi/coins"
import type { OfferAt } from "@ktrader/live/capture/day"

import { dayOf, hourOf } from "./format"
import type { Line } from "./format"
import type { GapStat } from "./pack"
import { readHour, readManifest, SealedError } from "./reader"
import { bookAt } from "./replay"
import type { FileStore } from "./stores"

interface Hour {
  lines: Line[]
  laterDoubts: GapStat[]
}

/** @param now The time now, epoch ms. It decides what is still sealed. */
export function recordedOffers(store: FileStore, now: number): OfferAt {
  /** One hour of one series fills some megabytes, so only the last one is kept. Signals come in the order of their closes. */
  let last: { name: string; hour: Promise<Hour | null> } | null = null
  /** The strategies ask for the same moments. */
  let books = new Map<string, Promise<Book | null>>()

  const open = async (stream: string, name: string): Promise<Hour | null> => {
    const manifest = await readManifest(store, dayOf(name))
    const isThere = manifest?.files.some(
      (file) => file.stream === stream && file.hour === name
    )
    if (!isThere) return null
    try {
      const hour = await readHour(store, stream, name, { now })
      const lines: Line[] = []
      for await (const line of hour.lines()) lines.push(line)
      return { lines, laterDoubts: hour.laterDoubts }
    } catch (error) {
      if (error instanceof SealedError) return null
      throw error
    }
  }

  return async (ticker, side, ts) => {
    const stream = seriesOf(ticker)
    const name = `${stream} ${hourOf(ts)}`
    if (last?.name !== name) {
      last = { name, hour: open(stream, hourOf(ts)) }
      books = new Map()
    }
    const hour = await last.hour
    if (hour === null) return undefined
    const key = `${ticker} ${ts}`
    const known =
      books.get(key) ?? bookAt(hour.lines, ticker, ts, hour.laterDoubts)
    books.set(key, known)
    const book = await known
    if (book === null) return undefined
    const [bid, ask] = [book.bids[0], book.asks[0]]
    return bestOffer(side, { bid: bid?.price ?? null, ask: ask?.price ?? null })
  }
}
