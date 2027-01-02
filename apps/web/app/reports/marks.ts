/**
 * What the contracts that an account still held at the end of a period could be sold for then:
 * the best bid and ask of that minute. Kalshi's candles say it of a moment that is over, and
 * the market itself of now.
 *
 * It names a market's price of a moment that is over, so it asks the seal: an agent gets no
 * price of a market that is kept for a test.
 */
import type { PositionMark } from "@ktrader/core/records/statement-trades"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import { type Caller, isSealedTicker, needsSpec } from "@ktrader/live/jobs/seal"

const MINUTE = 60_000
/** With no trade and no offer in this time, nobody knows the price. */
const LOOK_BACK = 10 * MINUTE
/** More than a bot holds at once. Of an account with more, the rest has no value here. */
const MOST = 50

export type MarkSource = Pick<KalshiRest, "markets" | "candles">

/** @param atTs The end of the period, or now. */
export async function readMarks(
  rest: MarkSource,
  tickers: readonly string[],
  {
    atTs,
    now,
    caller,
    signal,
  }: { atTs: number; now: number; caller: Caller; signal?: AbortSignal }
): Promise<Record<string, PositionMark>> {
  const asked = [...new Set(tickers)]
    .filter(
      (ticker) =>
        !isSealedTicker(ticker, now, caller) &&
        !(caller === "agent" && needsSpec(ticker))
    )
    .slice(0, MOST)
  const marks: Record<string, PositionMark> = {}
  if (asked.length === 0) return marks
  if (now - atTs < MINUTE) {
    for (const { spec, quote } of await rest.markets(
      { tickers: asked },
      signal
    ))
      marks[spec.ticker] = { bid: quote.bid, ask: quote.ask }
    return marks
  }
  for (const archive of [false, true]) {
    const open = asked.filter((ticker) => !(ticker in marks))
    if (open.length === 0) break
    const found = await rest.candles(
      open,
      { fromTs: atTs - LOOK_BACK, toTs: atTs, minutes: 1, archive },
      signal
    )
    for (const [ticker, candles] of found) {
      const last = candles.findLast(({ endTs }) => endTs <= atTs)
      if (last?.bid && last.ask)
        marks[ticker] = { bid: last.bid.close, ask: last.ask.close }
    }
  }
  return marks
}

/** How long an answer is good enough, also the answer that Kalshi said no: another choice on the page asks it again. */
const KEEP = MINUTE
const MOST_KEPT = 50
const kept = new Map<
  string,
  { ts: number; marks: ReturnType<typeof readMarks> }
>()

/** The same, asked at most once a minute: a few such reads use up what the quick reads may ask of Kalshi. */
export function keptMarks(
  rest: MarkSource,
  tickers: readonly string[],
  asked: Parameters<typeof readMarks>[2]
): ReturnType<typeof readMarks> {
  const { atTs, now, caller } = asked
  const minute = Math.floor(atTs / MINUTE)
  const name = [caller, minute, ...[...new Set(tickers)].sort()].join(" ")
  const before = kept.get(name)
  if (before && Math.abs(now - before.ts) < KEEP) return before.marks
  const marks = readMarks(rest, tickers, asked)
  kept.delete(name)
  kept.set(name, { ts: now, marks })
  for (const oldest of [...kept.keys()].slice(0, -MOST_KEPT))
    kept.delete(oldest)
  return marks
}
