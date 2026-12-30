/**
 * What order books really offered, for the sums of a test (`BookOffers` in
 * `@ktrader/core/account`). The saved days of a series have prices and no sizes.
 *
 * The bot, on paper and with real money, writes down the quote at each of its signals
 * (`SignalLine` in `@ktrader/core`). Those are the moments at which a strategy buys, so what
 * the best price offered then is what an order of a test could have bought at the price that
 * the test pays. The bot itself also takes the next prices of the book as long as they are
 * worth it, and pays more for those contracts. A test has no such prices, so it leaves them out.
 *
 * The scores job measures this and saves it. The Backtest page reads what is saved.
 */
import type { SignalEntry } from "@ktrader/core"
import type { BookOffers } from "@ktrader/core/account"
import {
  type Db,
  type DocumentStore,
  type JsonDocument,
  jsonDocument,
  listDeletedRuns,
  readBotStatus,
  readSignals,
  type Viewer,
  withoutRuns,
} from "@ktrader/db"
import { isCount, isMoment, listOf, recordOf, shape } from "@ktrader/db/check"
import { seriesOf } from "@ktrader/kalshi/coins"

/** With fewer looks at the books of a series nobody can say what they offer. */
export const LEAST_LOOKS = 100
/** The newest ones count: books grow and shrink with the market. */
export const MOST_LOOKS = 500
/** How much of the end of each log is read: 100 of its files, some weeks of a bot with several strategies. */
const LINES_READ = 20_000

interface SavedOffers {
  /** When they were measured. */
  ts: number
  offers: BookOffers
}

const isSaved = shape<SavedOffers>({
  ts: isMoment,
  offers: recordOf(listOf(isCount)),
})

export const offersDocument = ({ userId }: Viewer): JsonDocument<SavedOffers> =>
  jsonDocument(`strategies/${userId}/scores/offers.json`, (saved) =>
    isSaved(saved) ? saved : null
  )

/**
 * What the best price offered at every signal to buy, by series, the newest last. Strategies
 * that saw the same quote had one look together. A series with fewer than `LEAST_LOOKS` is left out.
 */
export function offersIn(entries: readonly SignalEntry[]): BookOffers {
  const looks = new Map<string, { ts: number; series: string; size: number }>()
  for (const { line } of entries) {
    if (line.kind !== "signal") continue
    const { ticker, side, quote } = line
    const { ts } = quote
    const size = side === "yes" ? quote.askQty : quote.bidQty
    if (size > 0)
      looks.set(`${ticker} ${side} ${ts}`, {
        ts,
        series: seriesOf(ticker),
        size,
      })
  }
  const offers: Record<string, number[]> = {}
  for (const { series, size } of [...looks.values()].sort(
    (a, b) => a.ts - b.ts
  ))
    (offers[series] ??= []).push(size)
  return Object.fromEntries(
    Object.entries(offers)
      .filter(([, sizes]) => sizes.length >= LEAST_LOOKS)
      .map(([series, sizes]) => [series, sizes.slice(-MOST_LOOKS)])
  )
}

/**
 * Reads the end of both logs, saves what it finds and gives it back. Throws when a log or the
 * list of deleted runs cannot be read: without that list a deleted run would come back here.
 */
export async function measureOffers(
  store: DocumentStore,
  viewer: Viewer,
  openDb: () => Promise<Db | null>,
  now: number
): Promise<BookOffers> {
  const logs = await Promise.all(
    (["paper", "real"] as const).map(async (side) => {
      const owner = { ...viewer, side }
      const end = (await readBotStatus(store, owner))?.signals?.seq ?? 0
      return end === 0
        ? []
        : readSignals(store, owner, Math.max(1, end - LINES_READ + 1))
    })
  )
  const db = logs.some((lines) => lines.length > 0) ? await openDb() : null
  const deleted = db ? await listDeletedRuns(db, viewer) : []
  const offers = offersIn(
    logs.flatMap((lines) =>
      withoutRuns(
        lines,
        deleted.map(({ runId }) => runId)
      )
    )
  )
  const document = offersDocument(viewer)
  // The job's lease sees to it that nobody else writes this document.
  if (Object.keys(offers).length > 0 || (await document.load(store)).value)
    await document.save(store, { ts: now, offers })
  return offers
}

/** What was measured last. Nothing before the first time, or when the document is damaged. */
export const readOffers = async (
  store: DocumentStore,
  viewer: Viewer
): Promise<BookOffers> =>
  (await offersDocument(viewer).load(store)).value?.offers ?? {}
