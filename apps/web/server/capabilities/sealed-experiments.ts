/**
 * Which experiments have a result that the seal of `packages/live/src/jobs/seal.ts` keeps
 * from the caller. The seal shuts markets. An experiment says only in words which data it
 * read, so this goes by those words, and by its last day.
 */
import type { Experiment } from "@ktrader/core/experiments"
import { type Caller, SEALED_WORDS, sealedAfter } from "@ktrader/live/jobs/seal"

const DAY = 24 * 60 * 60_000

export const SEALED_RESULT = `Not shown to an agent. ${SEALED_WORDS} The owner sees the result on the Research page.`

/** Whether the source names Bitcoin's 15-minute contracts: by their series, or by the coin and the length. */
const isOnBitcoinQuarters = (source: string): boolean =>
  /KXBTC15M/i.test(source) ||
  (/\b(BTC|bitcoin)\b/i.test(source) && /\b15[- ]?min/i.test(source))

/**
 * Data without a last day counts as sealed: nobody can tell from it that those weeks are not in
 * it. One of the old record can say so itself, whatever its data.
 */
export function isSealedExperiment(
  {
    data: { source, to },
    imported,
  }: Pick<Experiment, "data"> & Partial<Pick<Experiment, "imported">>,
  caller: Caller
): boolean {
  const sealed = sealedAfter("KXBTC15M", caller)
  return (
    sealed < Infinity &&
    (imported?.fromSealedWeeks === true ||
      (isOnBitcoinQuarters(source) &&
        (to === null || Date.parse(to) + DAY > sealed)))
  )
}
