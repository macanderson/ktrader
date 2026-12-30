/**
 * Keeps up to date how far our own odds can be trusted, one document per series.
 *
 * All of it follows from finished markets. If the document is lost or damaged, the
 * last weeks are read again (`goOnFrom`). What the months before that taught comes from
 * a second document that never changes. Without it the trust starts near zero, and
 * hardly any contract looks cheap for months.
 *
 * Weights belong to the odds they were learned on. So the odds of the nightly numbers
 * have weights of their own, in documents of their own under "trust/nightly/", and
 * neither side ever reads the other's.
 */
import type { MarketBars } from "@ktrader/core"
import {
  type Learned,
  learnFrom,
  type Night,
  type PartTrust,
  PARTS,
  withEarlier,
} from "@ktrader/core/learning/trust"
import { type Numbers, onNightly } from "@ktrader/core/pricing/nightly"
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
  type NextBars,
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

const folderOf = (numbers: Numbers): string =>
  numbers === "nightly" ? "trust/nightly/" : "trust/"

const documentOf = (
  series: PastSeries,
  numbers?: Numbers
): JsonDocument<TrustState> =>
  jsonDocument(`${folderOf(numbers)}${series}.json`, (saved) =>
    isState(saved) ? saved : null
  )

/** What was learned from the time before the app began to watch. Worked out once, from stored history. */
const earlierOf = (
  series: PastSeries,
  numbers?: Numbers
): JsonDocument<Learned> =>
  jsonDocument(`${folderOf(numbers)}earlier/${series}.json`, (saved) =>
    isLearned(saved) ? saved : null
  )

/** The trust in the odds that these numbers give. Null when there is no usable document. */
export const readTrust = async (
  store: DocumentStore,
  series: PastSeries,
  numbers?: Numbers
): Promise<TrustState | null> =>
  (await documentOf(series, numbers).load(store)).value

export interface Learning {
  /** By series, the way the engine wants it. */
  learned: Record<string, Learned>
  /** By series, the moment up to which it learned from what had closed. */
  through: Record<string, number>
}

/** What was learned about these series, and how far each has come. One without a usable document is left out. */
export async function readLearning(
  store: DocumentStore,
  wanted: readonly PastSeries[] = PAST_SERIES,
  numbers?: Numbers
): Promise<Learning> {
  const states = await Promise.all(
    wanted.map((series) => readTrust(store, series, numbers))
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
 *
 * The trust in the odds of the nightly numbers only goes on here, once `beginNightlyTrust`
 * has begun it. `now` is then at most the end of the day that the newest night holds for.
 */
export async function advanceTrust(
  store: DocumentStore,
  series: PastSeries,
  load: BarsLoader,
  now: number,
  signal?: AbortSignal,
  numbers?: Numbers
): Promise<boolean> {
  const document = documentOf(series, numbers)
  const { value, etag } = await document.load(store)
  if (numbers === "nightly" && !value) return false
  const reached = value?.through ?? null
  const from = await goOnFrom(load, series, reached, now, signal)
  const next = await nextBars(load, series, from, now, signal)
  if (!next) return false
  const bars = withOddsOf(numbers, next.bars)
  // A market without those odds would teach nothing and never be asked for again.
  if (bars.length < next.bars.length) return false
  const { value: earlier } = await earlierOf(series, numbers).load(store)
  const saved = await document.replace(
    store,
    learnMore(value, earlier, { bars, through: next.through }),
    etag
  )
  return saved !== null && next.isBehind
}

/** Finished markets, and the moment until which they are all there are. */
export interface Lessons extends Pick<NextBars, "through"> {
  bars: readonly MarketBars[]
}

/**
 * Begins the trust in the odds of the nightly numbers with days that are saved, oldest
 * first: reading those weeks from Kalshi again would take hours. It goes as far as the
 * last day with such odds, and `advanceTrust` goes on from there. Says whether it has
 * begun now. It does not where it had, and where no market has such odds.
 */
export async function beginNightlyTrust(
  store: DocumentStore,
  series: PastSeries,
  days: AsyncIterable<Lessons>
): Promise<boolean> {
  const document = documentOf(series, "nightly")
  const { value, etag } = await document.load(store)
  if (value) return false
  const { value: earlier } = await earlierOf(series, "nightly").load(store)
  let state: TrustState | null = null
  for await (const { bars, through } of days) {
    const known = withOddsOf("nightly", bars)
    if (known.length > 0)
      state = learnMore(state, earlier, { bars: known, through })
  }
  return state !== null && (await document.replace(store, state, etag)) !== null
}

/** The markets that have the odds that these numbers give, with those in place. */
const withOddsOf = (
  numbers: Numbers,
  bars: readonly MarketBars[]
): readonly MarketBars[] =>
  numbers === "nightly"
    ? bars.flatMap((market) => onNightly(market) ?? [])
    : bars

/** What is known after these markets as well. */
function learnMore(
  value: TrustState | null,
  earlier: Learned | null,
  { bars, through }: Lessons
): TrustState {
  const known = value?.learned ?? null
  const { learned, nights } = learnFrom(
    known && earlier ? withEarlier(known, earlier) : (known ?? earlier),
    bars
  )
  return {
    through,
    learned,
    nights: [...(value?.nights ?? []), ...nights].slice(-NIGHTS),
  }
}
