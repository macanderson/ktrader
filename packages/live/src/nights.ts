/**
 * The nights of a coin: the numbers of its price model, learned again at every
 * midnight UTC. One document per coin, "model/nights/<coin>.json".
 *
 * `jobs/nights.ts` makes them. Only rules that ask for them go by them
 * (`entry.numbers`). Everything else keeps the coin's fixed numbers.
 *
 * A night is never changed once it is there, because odds were worked out with it.
 */
import type { ModelNight } from "@ktrader/core/pricing/nightly"
import { modelOf } from "@ktrader/core/pricing/volatility-coins"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import {
  isAmount,
  isCount,
  isMoment,
  isNumber,
  listOf,
  orMissing,
  recordOf,
  shape,
} from "@ktrader/db/check"
import type { Check } from "@ktrader/db/check"

import { midnightBefore } from "./nightly-odds"

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** A night's numbers are there minutes after its midnight, and hold until the next one. An older one is late. */
export const NIGHT_LATE_MS = 27 * HOUR
/**
 * The same for the last night that the web app made, where the bot's server makes them: two
 * are missing. The job cannot make up for the first one, so that one says nothing about
 * whether it works by now. The next midnight does.
 */
export const NIGHT_LEFT_MS = NIGHT_LATE_MS + DAY
/** More than any rule that is replayed needs: the odds of older days are saved with their markets. */
const NIGHTS = 200

export interface CoinNights {
  /** Midnight UTC of the newest night. */
  through: number
  /** Oldest first, at least one. */
  nights: ModelNight[]
}

const isPositive: Check<number> = (value): value is number =>
  isAmount(value) && value > 0

const listOfLength =
  <T>(check: Check<T>, length: number): Check<T[]> =>
  (value): value is T[] =>
    listOf(check)(value) && value.length === length

/** A night has to fit the coin's fixed numbers, whose place it takes. */
function nightCheck(coin: string): Check<ModelNight> | null {
  const model = modelOf(coin)
  if (!model) return null
  const isNight = shape<ModelNight>({
    ts: isMoment,
    hours: listOfLength(isPositive, model.hours.length),
    minutes: listOfLength(isPositive, model.minutes.length),
    horizons: listOfLength(
      shape<ModelNight["horizons"][number]>({
        minutes: isCount,
        weights: listOfLength(isNumber, model.lags.length + 1),
      }),
      model.horizons.length
    ),
  })
  return (value): value is ModelNight =>
    isNight(value) &&
    value.horizons.every(
      ({ minutes }, i) => minutes === model.horizons[i]?.minutes
    )
}

function documentOf(coin: string): JsonDocument<CoinNights> {
  const isNight = nightCheck(coin)
  const isSaved =
    isNight && shape<CoinNights>({ through: isMoment, nights: listOf(isNight) })
  return jsonDocument(`model/nights/${coin}.json`, (saved) =>
    isSaved?.(saved) && saved.nights.at(-1)?.ts === saved.through ? saved : null
  )
}

/** Null when there is no usable document. */
export const readNights = async (
  store: DocumentStore,
  coin: string
): Promise<CoinNights | null> => (await documentOf(coin).load(store)).value

/** The nights of a coin until its night just before `closeTs`, or as far as they go, oldest first. Null when it has none. */
export type NightsOf = (
  coin: string,
  closeTs: number
) => Promise<readonly ModelNight[] | null>

/**
 * The nights for whoever prices past markets. Keep the function: a night never changes,
 * so a coin's document is read again only when it lacked the night that is wanted.
 */
export function createNightsOf(open: () => DocumentStore): NightsOf {
  const known = new Map<string, CoinNights>()
  return async (coin, closeTs) => {
    const before = known.get(coin)
    if (before && before.through >= midnightBefore(closeTs))
      return before.nights
    const saved = await readNights(open(), coin)
    if (saved) known.set(coin, saved)
    return saved?.nights ?? null
  }
}

/** Adds the nights that are not there yet. One that is there stays as it is. */
export async function addNights(
  store: DocumentStore,
  coin: string,
  nights: readonly ModelNight[]
): Promise<void> {
  await updateDocument(store, documentOf(coin), (saved) => {
    const before = saved?.nights ?? []
    const known = new Set(before.map(({ ts }) => ts))
    const added = nights.filter(({ ts }) => !known.has(ts))
    if (added.length === 0) return null
    const all = [...before, ...added].sort((a, b) => a.ts - b.ts).slice(-NIGHTS)
    return { through: all.at(-1)?.ts ?? 0, nights: all }
  })
}

/**
 * "jobs/nights.json": how far the nights have come. It is small, so whoever waits for
 * a night looks here and reads the nights themselves only when there is a new one.
 */
export interface NightsState {
  /** By coin: the newest night in its document. */
  nights: Record<string, number>
  /** By coin: the day of its index that it is stuck on, by its last midnight, and since when. It counts while that day is missing, also when newer ones fail too. */
  stuck: Record<string, { to: number; since: number }>
  /**
   * By coin whose newest night was made by the bot's server in place of the web app: the
   * last one that the web app had made before. Its next night takes the coin out. Missing
   * when there is none.
   */
  standInFrom?: Record<string, number>
  /**
   * By coin: when its nights came, oldest first, and until when those before had held
   * (0 without any). The last two are kept: they come once a day. Missing in what an older
   * version wrote. Then nobody can tell, and the newest night counts as always there.
   */
  came?: Record<string, NightsCame[]>
}

export interface NightsCame {
  ts: number
  heldUntil: number
}

const isState = shape<NightsState>({
  nights: recordOf(isMoment),
  stuck: recordOf(shape({ to: isMoment, since: isMoment })),
  standInFrom: orMissing(recordOf(isMoment)),
  came: orMissing(
    recordOf(listOf(shape<NightsCame>({ ts: isMoment, heldUntil: isMoment })))
  ),
})
const stateDocument = jsonDocument<NightsState>("jobs/nights.json", (saved) =>
  isState(saved) ? saved : null
)

export const readNightsState = async (
  store: DocumentStore
): Promise<NightsState> =>
  (await stateDocument.load(store)).value ?? { nights: {}, stuck: {} }

/** Adds to what the state says about single coins. `madeTs` is when these nights came. `isStandIn` when the bot's server has made them. */
export const rememberNights = (
  store: DocumentStore,
  {
    nights = {},
    stuck,
    madeTs,
  }: Partial<Pick<NightsState, "nights" | "stuck">> & { madeTs?: number },
  isStandIn = false
): Promise<void> =>
  updateDocument(store, stateDocument, (saved) => {
    const known = saved?.standInFrom ?? {}
    const others = Object.entries(known).filter(([coin]) => !(coin in nights))
    // A coin that never had a night has none of the web app's. Its first one stands for that moment.
    const mine = Object.entries(nights).map(
      ([coin, ts]) => [coin, known[coin] ?? saved?.nights[coin] ?? ts] as const
    )
    const standInFrom = [...others, ...(isStandIn ? mine : [])]
    const before = saved ?? { nights: {} }
    const came = Object.entries(nights).flatMap(([coin, newest]) => {
      const heldUntil = nightsHoldUntil(before, coin)
      return madeTs === undefined || newest < heldUntil
        ? []
        : [
            [
              coin,
              [...(saved?.came?.[coin] ?? []), { ts: madeTs, heldUntil }].slice(
                -2
              ),
            ] as const,
          ]
    })
    return {
      nights: { ...saved?.nights, ...nights },
      stuck: { ...saved?.stuck, ...stuck },
      ...(standInFrom.length > 0 && {
        standInFrom: Object.fromEntries(standInFrom),
      }),
      ...((saved?.came ?? came.length > 0) && {
        came: { ...saved?.came, ...Object.fromEntries(came) },
      }),
    }
  })

/** The midnight at which the newest night of a coin that was there at `ts` stops to hold. 0 when it had none. Without `ts`: the newest there is. */
export const nightsHoldUntil = (
  { nights, came }: Pick<NightsState, "nights" | "came">,
  coin: string,
  ts = Infinity
): number => {
  const later = came?.[coin]?.find((one) => one.ts > ts)
  if (later) return later.heldUntil
  const newest = nights[coin]
  return newest === undefined ? 0 : newest + DAY
}
