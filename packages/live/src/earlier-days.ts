/**
 * How far back the days from before learning began have been gone through, by series:
 * "jobs/earlier-days.json". `jobs/earlier-days.ts` goes through them, and what they
 * taught is in the trust itself (`addEarlierDay`).
 */
import { DAYS_BEHIND_A_NIGHT } from "@ktrader/core/pricing/nightly"
import type { DocumentStore } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db"
import { isCount, isMoment, recordOf, shape } from "@ktrader/db/check"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"

const DAY = 86_400_000
/** So many days in a row without anything to learn from: a series has not begun there yet. A day or two can be a gap. */
const EMPTY_DAYS = 7

export interface EarlierDays {
  /** The first midnight of the oldest day that was gone through. The day before it comes next. */
  from: number
  /** How many days in a row had nothing to teach, up to that one. */
  empty: number
  /** In how many runs the next day could not be read. */
  failures: number
}

const document = jsonDocument<Record<string, EarlierDays>>(
  "jobs/earlier-days.json",
  (saved) => (isSaved(saved) ? saved : null)
)
const isSaved = recordOf(
  shape<EarlierDays>({ from: isMoment, empty: isCount, failures: isCount })
)

/** By series. One whose earlier days nobody has begun with is not in it. */
export const readEarlierDays = async (
  store: DocumentStore
): Promise<Record<string, EarlierDays>> =>
  (await document.load(store)).value ?? {}

export const rememberEarlierDays = (
  store: DocumentStore,
  series: string,
  days: EarlierDays
): Promise<void> =>
  updateDocument(store, document, (saved) => ({ ...saved, [series]: days }))

/** Whether the first day of the series is behind us. */
export const isAtTheStart = ({ empty }: Pick<EarlierDays, "empty">): boolean =>
  empty >= EMPTY_DAYS

/**
 * Tells which days of a coin's index the next of these days rests on, by their last
 * midnight: those behind the night that begins with it, and behind the night before.
 */
export async function neededForEarlierDays(
  store: DocumentStore,
  coin: string
): Promise<(to: number) => boolean> {
  const reached = await readEarlierDays(store)
  const begins = UPDOWN_SERIES.flatMap((one) => {
    const days = reached[one.series]
    return days && one.coin.id === coin && !isAtTheStart(days)
      ? [days.from - DAY]
      : []
  })
  return (to) =>
    begins.some(
      (begin) => to <= begin && to > begin - (DAYS_BEHIND_A_NIGHT + 1) * DAY
    )
}
