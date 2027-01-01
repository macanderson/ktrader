/**
 * Which experiments have a result that no agent may read: those on Bitcoin's 15-minute
 * contracts from 6 December 2026 on. Those weeks are shut for every agent until the January
 * test has run and its result is recorded (the owner's decision of 1 January 2027, no ADR
 * number: cloud session). A person on a page reads everything.
 *
 * `packages/live/src/jobs/seal.ts` shuts the markets themselves. An experiment says only in
 * words which data it read, so this goes by those words, and by its last day.
 */
import type { ExperimentData } from "@ktrader/core/experiments"

const FIRST_SEALED_DAY = "2026-12-06"

export const SEALED_RESULT =
  "Not shown to an agent: it rests on Bitcoin's 15-minute contracts from 6 December 2026 on, which stay unseen for agents until the January test has its result. The owner sees it on the Research page."

/** Whether the source names Bitcoin's 15-minute contracts: by their series, or by the coin and the length. */
const isOnBitcoinQuarters = (source: string): boolean =>
  /KXBTC15M/i.test(source) ||
  (/\b(BTC|bitcoin)\b/i.test(source) && /\b15[- ]?min/i.test(source))

/** Data without a last day counts as sealed: nobody can tell from it that those weeks are not in it. */
export const isSealedForAgents = ({ source, to }: ExperimentData): boolean =>
  isOnBitcoinQuarters(source) && (to === null || to >= FIRST_SEALED_DAY)
