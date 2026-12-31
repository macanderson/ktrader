/** The profit of a bot's trades over time, as a line that a chart can draw. */
import type { EquityPoint } from "../bot"
import type { BotTrade } from "./bot-trades"

/**
 * What these trades had made together at each moment one of them got its result,
 * oldest first, after a first point with nothing. The last point is the profit of
 * all of them. A trade without a result is not in it.
 *
 * @param from When the line begins: the start of the run.
 * @param endOf When a market ended, read off its ticker. Null when that cannot be read. Then its last fill counts.
 */
export function profitCurve(
  trades: readonly Pick<BotTrade, "ticker" | "ts" | "pnl">[],
  from: number,
  endOf: (ticker: string) => number | null
): EquityPoint[] {
  const made = new Map<number, number>()
  for (const { ticker, ts, pnl } of trades)
    if (pnl !== null) {
      const at = Math.max(from, endOf(ticker) ?? ts)
      made.set(at, (made.get(at) ?? 0) + pnl)
    }
  const curve: EquityPoint[] = [{ ts: from, pnl: 0 }]
  for (const [ts, pnl] of [...made].sort(([a], [b]) => a - b))
    curve.push({ ts, pnl: (curve.at(-1)?.pnl ?? 0) + pnl })
  return curve
}
