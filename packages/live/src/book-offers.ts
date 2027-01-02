/**
 * What order books really offered, for the sums of a test (`BookOffers` in
 * `@ktrader/core/account`). The saved days of a series have prices and no sizes.
 *
 * Every bot, on paper and with real money, writes down the quote at each of its signals
 * (`SignalLine` in `@ktrader/core`). Those are the moments at which a strategy buys, so what
 * the best price offered then is what an order of a test could have bought at the price that
 * the test pays. The bot itself also takes the next prices of the book as long as they are
 * worth it, and pays more for those contracts. A test has no such prices, so it leaves them out.
 *
 * The scores job measures this and saves it. The Backtest page reads what is saved. Every
 * look is saved with its runs, because a run can be deleted after the job measured it: whoever
 * reads the looks leaves out those of the runs that are deleted by then.
 *
 * A look at a market that is sealed for agents (`jobs/seal.ts`) counts for nobody, people
 * included: a result has to be the same for the page, a program and the nightly tests, and
 * agents read all three. It is neither saved nor taken from a document of an older version.
 * The bots go on reading their own logs. Once the seal is lifted, the next measurement has them.
 */
import type { SignalEntry } from "@ktrader/core"
import { isSaleSignal } from "@ktrader/core/bot"
import type { BookOffers } from "@ktrader/core/account"
import type { Qty } from "@ktrader/core/units"
import {
  type Db,
  type DocumentStore,
  type JsonDocument,
  jsonDocument,
  listDeletedRuns,
  ownerOfBot,
  readBotList,
  readBotStatus,
  readSignals,
  type Viewer,
  withoutRuns,
} from "@ktrader/db"
import { tenantFolder } from "@ktrader/db/tenant-documents"
import {
  isCount,
  isId,
  isMoment,
  listOf,
  orMissing,
  recordOf,
  shape,
} from "@ktrader/db/check"
import { seriesOf } from "@ktrader/kalshi/coins"

import { sealedAfter } from "./jobs/seal"

/** With fewer looks at the books of a series nobody can say what they offer. */
export const LEAST_LOOKS = 100
/** The newest ones count: books grow and shrink with the market. */
export const MOST_LOOKS = 500
/** How much is read of the ends of all logs together: 200 of their files, some weeks of two bots with several strategies. */
const LINES_READ = 40_000

/** What a book offered at one moment, and which runs of the bots looked at it. */
interface Look {
  size: Qty
  runs: string[]
  /** When the market closes, which the seal goes by. Missing in a document from before 1 January 2027, 12:00 UTC. */
  closeTs?: number
}
/** By series, the newest last. */
type Looks = Record<string, Look[]>

interface SavedLooks {
  /** When they were measured. */
  ts: number
  looks: Looks
}

const isSaved = shape<SavedLooks>({
  ts: isMoment,
  looks: recordOf(
    listOf(
      shape<Look>({
        size: isCount,
        runs: listOf(isId),
        closeTs: orMissing(isMoment),
      })
    )
  ),
})

export const looksDocument = (viewer: Viewer): JsonDocument<SavedLooks> =>
  jsonDocument(
    `${tenantFolder("strategies", viewer)}scores/offers.json`,
    (saved) => (isSaved(saved) ? saved : null)
  )

/** A look that does not say when its market closes counts as sealed in a series that has sealed markets. */
const isOpenLook = (series: string, closeTs = Infinity): boolean => {
  const sealed = sealedAfter(series, "agent")
  return sealed === Infinity || closeTs <= sealed
}

/**
 * What the best price offered at every signal to buy. Strategies and bots that saw the same
 * quote had one look together.
 */
export function looksIn(entries: readonly SignalEntry[]): Looks {
  const seen = new Map<string, Look & { ts: number; series: string }>()
  for (const { line } of entries) {
    if (line.kind !== "signal" || isSaleSignal(line)) continue
    const { runId, ticker, side, quote, closeTs } = line
    const series = seriesOf(ticker)
    if (!isOpenLook(series, closeTs)) continue
    const { ts } = quote
    const size = side === "yes" ? quote.askQty : quote.bidQty
    if (size <= 0) continue
    const key = `${ticker} ${side} ${ts}`
    const look = seen.get(key)
    if (!look) seen.set(key, { ts, series, size, runs: [runId], closeTs })
    else if (!look.runs.includes(runId)) look.runs.push(runId)
  }
  const looks: Looks = {}
  for (const { series, size, runs, closeTs } of [...seen.values()].sort(
    (a, b) => a.ts - b.ts
  ))
    (looks[series] ??= []).push({ size, runs, closeTs })
  return Object.fromEntries(
    Object.entries(looks).map(([series, all]) => [
      series,
      all.slice(-MOST_LOOKS),
    ])
  )
}

/** The sizes of the looks that a run which still exists had. A series with fewer than `LEAST_LOOKS` is left out. */
export function offersOf(
  looks: Looks,
  deletedRuns: readonly string[]
): BookOffers {
  const isKept = ({ runs }: Look): boolean =>
    runs.some((runId) => !deletedRuns.includes(runId))
  return Object.fromEntries(
    Object.entries(looks)
      .map(
        ([series, all]) =>
          [
            series,
            all
              .filter(
                (look) => isOpenLook(series, look.closeTs) && isKept(look)
              )
              .map(({ size }) => size),
          ] as const
      )
      .filter(([, sizes]) => sizes.length >= LEAST_LOOKS)
  )
}

/** The ids of the deleted runs. Throws when the database does not say: without them a deleted run would come back here. */
async function deletedRunsOf(
  viewer: Viewer,
  openDb: () => Promise<Db | null>
): Promise<string[]> {
  const db = await openDb()
  return db ? (await listDeletedRuns(db, viewer)).map(({ runId }) => runId) : []
}

/**
 * Reads the end of the log of every bot, saves what it finds and gives it back. Throws when a
 * log, the list of the bots or that of the deleted runs cannot be read.
 */
export async function measureOffers(
  store: DocumentStore,
  viewer: Viewer,
  openDb: () => Promise<Db | null>,
  now: number
): Promise<BookOffers> {
  const list = await readBotList(store, viewer)
  if (!list) throw new Error("The list of the bots cannot be read.")
  const written = await Promise.all(
    list.bots.map(async (bot) => {
      const owner = ownerOfBot(viewer, bot)
      const end = (await readBotStatus(store, owner))?.signals.seq ?? 0
      return end === 0 ? [] : [{ owner, end }]
    })
  )
  const ends = written.flat()
  const each = Math.floor(LINES_READ / Math.max(1, ends.length))
  const logs = await Promise.all(
    ends.map(({ owner, end }) =>
      readSignals(store, owner, Math.max(1, end - each + 1))
    )
  )
  const deleted = logs.some((lines) => lines.length > 0)
    ? await deletedRunsOf(viewer, openDb)
    : []
  const looks = looksIn(logs.flatMap((lines) => withoutRuns(lines, deleted)))
  const document = looksDocument(viewer)
  // The job's lease sees to it that nobody else writes this document.
  if (Object.keys(looks).length > 0 || (await document.load(store)).value)
    await document.save(store, { ts: now, looks })
  return offersOf(looks, deleted)
}

/**
 * What was measured last, without the runs that were deleted since. Nothing before the first
 * time, or when the document is damaged. Throws when the list of deleted runs cannot be read.
 */
export async function readOffers(
  store: DocumentStore,
  viewer: Viewer,
  openDb: () => Promise<Db | null>
): Promise<BookOffers> {
  const saved = (await looksDocument(viewer).load(store)).value
  return saved ? offersOf(saved.looks, await deletedRunsOf(viewer, openDb)) : {}
}
