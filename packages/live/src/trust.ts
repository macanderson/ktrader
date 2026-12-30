/**
 * Keeps up to date how far our own odds can be trusted, one document per series.
 *
 * All of it follows from finished markets. If the document is lost or damaged, the
 * last weeks are read again (`goOnFrom`). What the months before that taught comes from
 * a second document that never changes. Without it the trust starts near zero, and
 * hardly any contract looks cheap for months.
 */
import {
  type Learned,
  learnFrom,
  type Night,
  type PartTrust,
  PARTS,
  withEarlier,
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
  goOnFrom,
  nextBars,
  PAST_SERIES,
  type PastSeries,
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
const isLearned = shape<Learned>({
  first: isCount,
  day: isCount,
  before: isEvidence,
  today: isEvidence,
})
const isState = shape<TrustState>({
  through: isMoment,
  learned: orNull(isLearned),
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

/** What was learned from the time before the app began to watch. Worked out once, from stored history. */
const earlierOf = (series: PastSeries): JsonDocument<Learned> =>
  jsonDocument(`trust/earlier/${series}.json`, (saved) =>
    isLearned(saved) ? saved : null
  )

/** Null when there is no usable document. */
export const readTrust = async (
  store: DocumentStore,
  series: PastSeries
): Promise<TrustState | null> => (await documentOf(series).load(store)).value

export interface Learning {
  /** By series, the way the engine wants it. */
  learned: Record<string, Learned>
  /** By series, the moment up to which it learned from what had closed. */
  through: Record<string, number>
}

/** What was learned about these series, and how far each has come. One without a usable document is left out. */
export async function readLearning(
  store: DocumentStore,
  wanted: readonly PastSeries[] = PAST_SERIES
): Promise<Learning> {
  const states = await Promise.all(
    wanted.map((series) => readTrust(store, series))
  )
  const learning: Learning = { learned: {}, through: {} }
  states.forEach((state, index) => {
    const series = wanted[index]
    if (series === undefined || !state?.learned) return
    learning.learned[series] = state.learned
    learning.through[series] = state.through
  })
  return learning
}

/** What was learned about every series, the way the engine wants it. */
export const readLearned = async (
  store: DocumentStore
): Promise<Record<string, Learned>> => (await readLearning(store)).learned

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
  const reached = value?.through ?? null
  const from = await goOnFrom(load, series, reached, now, signal)
  const next = await nextBars(load, series, from, now, signal)
  if (!next) return false
  const known = value?.learned ?? null
  const { value: earlier } = await earlierOf(series).load(store)
  const { learned, nights } = learnFrom(
    known && earlier ? withEarlier(known, earlier) : (known ?? earlier),
    next.bars
  )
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
