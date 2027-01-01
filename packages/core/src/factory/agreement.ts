/**
 * Whether the live days of a candidate show by themselves what its first reading showed. A lab that was early when
 * the days were saved shows a worthless program as a good one, and nothing that reads saved days sees it. So a first
 * reading admits to paper, and the word for real money also needs this. Decided by the lead session, 1 January 2027
 * (no ADR number: cloud session).
 *
 * It sees such a lab only when somebody else wrote the live days down, as they happened. Days that are saved the same
 * way as the first ones are early too, and agree: `ForwardLine.live`. A candidate that passed by luck it sees in both.
 *
 * The first reading is left out of the sum on purpose. How far the live days lie below it shows an early lab, and
 * not a worthless candidate that was lucky: its luck stays in the difference however long one waits (54 of 100 were
 * seen after 84 days).
 */
import type { BacktestTrade } from "../backtest"
import { MIN_TRADES } from "../sim/stats"
import { readingStats } from "./reading"

const DAY = 86_400_000
/** The days of the reading that the number was found with. Who read more days may show a smaller edge, which takes longer. */
const FOUND_WITH = 28

/**
 * One look, on the first day by which its days are there. Null until then. A look each day would let more of the
 * worthless through. Asked again later it says the same. Who bought too little by then has not shown it.
 */
export function agreementOf(
  /** What it bought of markets that opened at the admission or later. */
  live: readonly BacktestTrade[],
  /** `read`: how many days its first reading had. Everything before `until` is there. */
  {
    read,
    admittedAt,
    until,
  }: { read: number; admittedAt: number; until: number },
  { days, bar }: { days: number; bar: number }
): "agrees" | "in doubt" | null {
  const start = Math.ceil(admittedAt / DAY) * DAY
  const count = Math.ceil((days * Math.max(read, FOUND_WITH)) / FOUND_WITH)
  const end = start + count * DAY
  if (end > until) return null
  const own = live.filter(({ entryTs }) => entryTs >= start && entryTs < end)
  const isShown = own.length >= MIN_TRADES && readingStats(own, count).t >= bar
  return isShown ? "agrees" : "in doubt"
}
