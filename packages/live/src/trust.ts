/**
 * Keeps up to date how far our own odds can be trusted, one document per series.
 *
 * All of it follows from finished markets. If the document is lost or damaged, the
 * last month and a half is read again.
 */
import {
  type Learned,
  learnFrom,
  type Night,
  type PartTrust,
  PARTS,
} from "@ktrader/core/learning/trust"
import {
  type DocumentStore,
  type JsonDocument,
  jsonDocument,
} from "@ktrader/db"
import {
  type Check,
  isAmount,
  isCount,
  isMoment,
  isNumber,
  listOf,
  orNull,
  shape,
} from "@ktrader/db/check"

import {
  type BarsLoader,
  nextBars,
  PAST_SERIES,
  type PastSeries,
  startFor,
} from "./bars"

/** Nights kept for the Lab page and for rules that are replayed: a month and a half is needed. */
const NIGHTS = 100

export interface TrustState {
  /** Everything that closed by then has been counted. */
  through: number
  /** Null as long as there was nothing to learn from. */
  learned: Learned | null
  /** Oldest first. */
  nights: Night[]
}

/** One for every part of a contract's life. */
const everyPart =
  <T>(check: Check<T>): Check<T[]> =>
  (value): value is T[] =>
    listOf(check)(value) && value.length === PARTS.length

const isEvidence = everyPart(
  shape<Learned["today"][number]>({
    weight: isAmount,
    pull: isNumber,
    luck: isAmount,
  })
)
const isState = shape<TrustState>({
  through: isMoment,
  learned: orNull(
    shape<Learned>({
      first: isCount,
      day: isCount,
      before: isEvidence,
      today: isEvidence,
    })
  ),
  nights: listOf(
    shape<Night>({
      ts: isMoment,
      trust: everyPart(shape<PartTrust>({ share: isNumber, error: isAmount })),
    })
  ),
})

const documentOf = (series: PastSeries): JsonDocument<TrustState> =>
  jsonDocument(`trust/${series}.json`, (saved) =>
    isState(saved) ? saved : null
  )

/** Null when there is no usable document. */
export const readTrust = async (
  store: DocumentStore,
  series: PastSeries
): Promise<TrustState | null> => (await documentOf(series).load(store)).value

/** What was learned about every series, the way the engine wants it. */
export async function readLearned(
  store: DocumentStore
): Promise<Record<string, Learned>> {
  const found = await Promise.all(
    PAST_SERIES.map(async (series) => ({
      series,
      learned: (await readTrust(store, series))?.learned,
    }))
  )
  return Object.fromEntries(
    found.flatMap(({ series, learned }) =>
      learned ? [[series, learned] as const] : []
    )
  )
}

/**
 * Learns from what has finished since the last time, as much as `nextBars` reads at once. True while
 * there is more to do: call it again. Of two calls at once, one has worked in vain.
 */
export async function advanceTrust(
  store: DocumentStore,
  series: PastSeries,
  load: BarsLoader,
  now: number,
  signal?: AbortSignal
): Promise<boolean> {
  const document = documentOf(series)
  const { value, etag } = await document.load(store)
  const from = value?.through ?? startFor(series, now)
  const next = await nextBars(load, series, from, now, signal)
  if (!next) return false
  const { learned, nights } = learnFrom(value?.learned ?? null, next.bars)
  const saved = await document.replace(
    store,
    {
      through: next.through,
      learned,
      nights: [...(value?.nights ?? []), ...nights].slice(-NIGHTS),
    },
    etag
  )
  return saved !== null && next.isBehind
}
