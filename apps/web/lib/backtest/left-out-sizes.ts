/**
 * What is said beside a sum of money that no sizes of real order books held down. The seal
 * keeps those of some series out of every backtest (`isOpenLook` in
 * `packages/live/src/book-offers.ts`), for the page and for programs alike, so this asks the
 * same seal and goes away with it.
 */
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { sealedAfter } from "@ktrader/live/jobs/seal"

export const SIZES_LEFT_OUT =
  "The sizes of real order books are left out for these markets until the January test has its result. So this sum of money is too large. Go by the cents a contract."

/** Null where the sizes count. */
export function sizesNote(datasetId: string): string | null {
  const found = UPDOWN_SERIES.find(({ dataset }) => dataset === datasetId)
  return found && sealedAfter(found.series, "agent") < Infinity
    ? SIZES_LEFT_OUT
    : null
}
