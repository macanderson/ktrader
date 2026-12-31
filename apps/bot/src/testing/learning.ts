/** What the nightly learning leaves in the store, for a test that needs it there. */
import { PARTS } from "@ktrader/core/learning/trust"
import type { Learned } from "@ktrader/core/learning/trust"
import type { DocumentStore } from "@ktrader/db"

const evidence = PARTS.map(() => ({ weight: 0, pull: 0, luck: 0 }))
/** Says nothing about our odds. Its newest market is of the day that ends the lesson. */
const nothingNew = (through: number): Learned => ({
  first: 1,
  day: Math.floor((through - 1) / 86_400_000),
  before: evidence,
  today: evidence,
})

/**
 * Leaves what was learned about the contracts of one series from everything that
 * closed by `through`. Bitcoin's 15-minute ones unless another series is named. With
 * `standInFrom` the bot's server has learned it last (`TrustState`).
 */
export const leaveLearning = (
  store: DocumentStore,
  through: number,
  learned: Learned = nothingNew(through),
  series = "KXBTC15M",
  standInFrom?: number
): Promise<unknown> =>
  store.write(
    `trust/${series}.json`,
    JSON.stringify({ through, learned, nights: [], standInFrom })
  )
