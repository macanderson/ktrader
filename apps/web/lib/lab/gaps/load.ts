/** What the Lab shows of the gap scanner: what `gap_scan_read` answers. */
import { type GapScanAnswer, gapScanOf } from "@/server/capabilities/gap-scan"
import { logError } from "@/server/log"

import type { LabContext, Told } from "../experiments/load"

/** Gaps and tries in the lists of the page. */
const MOST = 20

export async function readLabGaps({
  store,
  now,
}: Pick<LabContext, "store" | "now">): Promise<
  Told<{ scan: GapScanAnswer; now: number }>
> {
  try {
    return {
      ok: true,
      value: { scan: await gapScanOf({ store, now }, MOST), now },
    }
  } catch (error) {
    logError("reading the gap scanner", error)
    return {
      ok: false,
      problem:
        "The storage did not answer, so the gaps are missing. Load the page again in a minute.",
    }
  }
}
