/** What the nightly learning leaves in the store, for a test that needs it there. */
import { PARTS } from "@ktrader/core/learning/trust"
import type { Learned } from "@ktrader/core/learning/trust"
import type { DocumentStore } from "@ktrader/db"

const evidence = PARTS.map(() => ({ weight: 1, pull: 0, luck: 0 }))
/** One day long ago, which says nothing about our odds. */
const NOTHING_NEW: Learned = {
  first: 1,
  day: 1,
  before: evidence,
  today: evidence,
}

/**
 * Leaves what was learned about the contracts of one series from everything that
 * closed by `through`. Bitcoin's 15-minute ones unless another series is named. With
 * `standInFrom` the bot's server has learned it last (`TrustState`).
 */
export const leaveLearning = (
  store: DocumentStore,
  through: number,
  learned: Learned = NOTHING_NEW,
  series = "KXBTC15M",
  standInFrom?: number
): Promise<unknown> =>
  store.write(
    `trust/${series}.json`,
    JSON.stringify({ through, learned, nights: [], standInFrom })
  )
