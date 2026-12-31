/** Made-up lines of the track of the strategies, saved the way the job saves them. None of the numbers is market data. */
import type { TrackLine } from "@ktrader/core/strategy/track"
import type { DocumentStore, Viewer } from "@ktrader/db"

import { monthOf, trackDocument } from "../track"

/** Writes the months of these lines in place of whatever is there. */
export async function saveTrack(
  store: DocumentStore,
  viewer: Viewer,
  lines: readonly TrackLine[]
): Promise<void> {
  for (const month of new Set(lines.map(({ live }) => monthOf(live.day)))) {
    const document = trackDocument(viewer, month)
    const { etag } = await document.load(store)
    await document.replace(
      store,
      { lines: lines.filter(({ live }) => monthOf(live.day) === month) },
      etag
    )
  }
}
