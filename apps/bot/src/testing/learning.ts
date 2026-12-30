/** What the nightly learning leaves in the store, for a test that needs it there. */
import { PARTS } from "@ktrader/core/learning/trust"
import type { DocumentStore } from "@ktrader/db"

/** Leaves what was learned about Bitcoin's 15-minute contracts from everything that closed by `through`. */
export async function leaveLearning(
  store: DocumentStore,
  through: number
): Promise<void> {
  const evidence = PARTS.map(() => ({ weight: 1, pull: 0, luck: 0 }))
  await store.write(
    "trust/KXBTC15M.json",
    JSON.stringify({
      through,
      learned: { first: 1, day: 1, before: evidence, today: evidence },
      nights: [],
    })
  )
}
