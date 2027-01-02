/**
 * The key that may read the account at Kalshi of whoever asks, and nothing else. There is no
 * fallback: a tenant that has connected none gets none, and never the one of the environment,
 * which is the owner's (`environmentVault`). Jobs take the owner's from `app/api/cron/cron.ts`.
 */
import type { Viewer } from "@ktrader/db"
import { environmentVault } from "@ktrader/db/viewer"
import { parseKey } from "@ktrader/live/open-hub"
import type { ReadKey } from "@ktrader/live/open-hub"

export async function readKeyOf(viewer: Viewer): Promise<ReadKey> {
  const vault = environmentVault()
  const handle = await vault.find(viewer, "read")
  return handle ? vault.open(handle, parseKey) : parseKey(null)
}
