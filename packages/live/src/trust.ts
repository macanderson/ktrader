/**
 * Keeps up to date how far our own odds can be trusted, one document per series.
 *
 * All of it follows from finished markets. If the document is lost or damaged, the
 * last weeks are read again (`goOnFrom`). What the months before that taught comes from
 * a second document, `earlierOf`. Without it the trust starts near zero, and hardly any
 * contract looks cheap for months.
 *
 * Weights belong to the odds they were learned on. So the odds of the nightly numbers
 * have weights of their own, in documents of their own under "trust/nightly/", and
 * neither side ever reads the other's. What the months before taught about them is
 * added day by day (`addEarlierDay`).
 */
import type { MarketBars } from "@ktrader/core"
import {
  type Learned,
  learnFrom,
  type Night,
  type PartTrust,
  PARTS,
  type Trust,
  trustOn,
  withEarlier,
} from "@ktrader/core/learning/trust"
import { type Numbers, onNightly } from "@ktrader/core/pricing/nightly"
import {
  type DocumentStore,
  type JsonDocument,
  jsonDocument,
  updateDocument,
} from "@ktrader/db"
import {
  type Check,
  isAmount,
  isCount,
  isMoment,
  isNumber,
  listOf,
  orMissing,
  orNull,
  shape,
} from "@ktrader/db/check"

import {
  type BarsLoader,
  goOnFrom,
  isClosedDay,
  type NextBars,
  nextBars,
  PAST_SERIES,
  type PastSeries,
} from "./bars"

const DAY = 86_400_000
/** Nights kept for the Lab page and for rules that are replayed: a month and a half is needed. */
const NIGHTS = 100

export interface TrustState {
  /** Everything that closed by then has been counted. */
  through: number
  /** Null as long as there was nothing to learn from. */
  learned: Learned | null
  /** Oldest first. */
  nights: Night[]
  /**
   * How far the web app's job had come when the bot's server began to learn in its place
   * (`jobs/self-learning.ts`). It lies in this document so that it changes together with
   * `through`. Missing while the job does it: its next lesson takes it away. `through`
   * and the notes of the job's runs cannot say who has learned.
   */
  standInFrom?: number
  /** Only of the odds of the nightly numbers: when `beginNightlyTrust` began it, with days that were long over. Missing in what an older version wrote. */
  begunTs?: number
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
  standInFrom: orMissing(isMoment),
  begunTs: orMissing(isMoment),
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

/**
 * What was learned from the time before the app began to watch. For the usual odds it was
 * worked out once, from stored history, and never changes. For the odds of the nightly
 * numbers it grows backwards (`jobs/earlier-days.ts`), whether or not somebody left one.
 */
const earlierOf = (
  series: PastSeries,
  numbers?: Numbers
): JsonDocument<Learned> =>
  jsonDocument(`${folderOf(numbers)}earlier/${series}.json`, (saved) =>
    isLearned(saved) ? saved : null
  )

/**
 * What these odds were trusted with when a market opened at `openTs`. Null when the
 * document does not say: it has no night at that moment or before it. `trustOn` answers
 * such a moment with no trust at all, which is true before anything was learned. It is
 * not true for the nights that the document has let go: it keeps the newest `NIGHTS`,
 * and one that was lost begins again a month and a half back (`advanceTrust`). Whoever
 * replays a rule to judge it asks here, so that a rule is never replayed without a
 * trust that it once had.
 */
export const keptTrustOn = (
  { nights }: Pick<TrustState, "nights">,
  openTs: number
): Trust | null => {
  const [first] = nights
  return first !== undefined && first.ts <= openTs
    ? trustOn(nights, openTs)
    : null
}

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
  /** By series, the UTC day (days since 1970) of the newest finished market that it learned from (`isUntaught`). */
  taughtDay: Record<string, number>
  /** Only the series that the bot's server learned last: how far the web app had come before (`TrustState`). */
  standInFrom: Record<string, number>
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
  const learning: Learning = {
    learned: {},
    through: {},
    taughtDay: {},
    standInFrom: {},
  }
  states.forEach((state, index) => {
    const series = wanted[index]
    if (series === undefined || !state?.learned) return
    learning.learned[series] = state.learned
    learning.through[series] = state.through
    learning.taughtDay[series] = state.learned.day
    if (state.standInFrom !== undefined)
      learning.standInFrom[series] = state.standInFrom
  })
  return learning
}

/**
 * Whether a whole UTC day with contracts to close lies between the newest market that the
 * learning took in and how far it has come. `through` also moves on where no market is
 * to be had, so that closed days are passed. So only this shows that the weights grow
 * old although the learning goes on.
 */
export function isUntaught(
  series: PastSeries,
  through: number,
  taughtDay: number
): boolean {
  for (let day = taughtDay + 1; (day + 1) * DAY <= through; day++)
    if (!isClosedDay(series, (day + 1) * DAY)) return true
  return false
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
 *
 * `isStandIn` is for the bot's server alone, which learns in place of the web app.
 */
export async function advanceTrust(
  store: DocumentStore,
  series: PastSeries,
  load: BarsLoader,
  now: number,
  signal?: AbortSignal,
  numbers?: Numbers,
  isStandIn = false
): Promise<boolean> {
  const document = documentOf(series, numbers)
  const { value, etag } = await document.load(store)
  if (numbers === "nightly" && !value) return false
  const reached = value?.through ?? null
  const from = await goOnFrom(load, series, reached, now, signal, numbers)
  const next = await nextBars(load, series, from, now, signal, numbers)
  if (!next) return false
  const bars = withOddsOf(numbers, next.bars)
  // A market without those odds would teach nothing and never be asked for again.
  if (bars.length < next.bars.length) return false
  const { value: earlier } = await earlierOf(series, numbers).load(store)
  const state = learnMore(value, earlier, { bars, through: next.through })
  // Nobody can tell since when the web app has not learned what is lost.
  const standInFrom = value?.standInFrom ?? value?.through ?? now
  const saved = await document.replace(
    store,
    isStandIn ? { ...state, standInFrom } : state,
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
 * begun now. It does not where it had, and where no market has such odds. `now` is kept as
 * `begunTs`. `isStandIn` as in `advanceTrust`.
 */
export async function beginNightlyTrust(
  store: DocumentStore,
  series: PastSeries,
  days: AsyncIterable<Lessons>,
  now: number,
  isStandIn = false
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
  if (!state) return false
  const begun = {
    ...state,
    begunTs: now,
    ...(isStandIn && { standInFrom: state.through }),
  }
  return (await document.replace(store, begun, etag)) !== null
}

/**
 * The midnight from which on the trust in the odds of the nightly numbers knows every
 * day, with the days of the earlier document. Null until `beginNightlyTrust` has begun it.
 */
export async function nightlyTrustFrom(
  store: DocumentStore,
  series: PastSeries
): Promise<number | null> {
  const [state, earlier] = await Promise.all([
    readTrust(store, series, "nightly"),
    earlierOf(series, "nightly").load(store),
  ])
  return state?.learned
    ? withDaysOf(earlier.value, state.learned).first * DAY
    : null
}

/**
 * Adds what the day before all of these taught about the odds of the nightly numbers.
 * Says whether it taught anything: without a market that has such odds nothing changes.
 *
 * Both documents get it, because the trust takes in the earlier one only once. That one
 * comes first: when a run stops between the two, the same day once more makes up for it,
 * and a day that is in already never counts twice (`withEarlier`).
 */
export async function addEarlierDay(
  store: DocumentStore,
  series: PastSeries,
  bars: readonly MarketBars[]
): Promise<boolean> {
  const { learned: day } = learnFrom(null, withOddsOf("nightly", bars))
  if (!day) return false
  const document = earlierOf(series, "nightly")
  await updateDocument(store, document, (saved) =>
    saved ? withEarlier(saved, day) : day
  )
  const { value: earlier } = await document.load(store)
  await updateDocument(store, documentOf(series, "nightly"), (saved) =>
    saved?.learned
      ? {
          ...saved,
          learned: withEarlier(withDaysOf(earlier, saved.learned), day),
        }
      : null
  )
  return true
}

/** What is known, with the days of the earlier document in front unless they are in it already. */
const withDaysOf = (earlier: Learned | null, known: Learned): Learned =>
  earlier ? withEarlier(known, earlier) : known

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
    known ? withDaysOf(earlier, known) : earlier,
    bars
  )
  return {
    through,
    learned,
    nights: [...(value?.nights ?? []), ...nights].slice(-NIGHTS),
    ...(value?.begunTs !== undefined && { begunTs: value.begunTs }),
  }
}
