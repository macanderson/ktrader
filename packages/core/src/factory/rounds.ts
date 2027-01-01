/**
 * A round is one bet: it begins with the first contract that is bought and ends when nothing is held any more. So
 * all strikes of one ladder that are held to one settlement are one round, and no loss falls out of it because
 * something beside it closed first. `FreezeLine.mostContracts` counts by it, in the first reading as in the forward
 * judge.
 *
 * It goes by what is held and not by what is open. Ladders for a day open days before they settle, so there is
 * always one open, and a round of open markets would never end.
 *
 * Two bets that are held at once are one round, also when they settle on different numbers at different moments.
 * The evidence of the forward judge multiplies, and that is fair only while a round begins after the one before it
 * has ended: half way through a bet its price has told a part of how it ends. Who always holds something has one
 * round that never ends, and nothing is ever proven by it. To be judged it buys after the last settlement.
 *
 * Decided by the agent that built it, 1 January 2027 (no ADR number: cloud session).
 */
import type { BacktestTrade } from "../backtest"
import { CONTRACT } from "../units"

const DAY = 86_400_000

interface Round {
  from: number
  end: number
  trades: BacktestTrade[]
}

function allRounds(trades: readonly BacktestTrade[]): Round[] {
  const rounds: Round[] = []
  for (const trade of [...trades].sort((a, b) => a.entryTs - b.entryTs)) {
    const { entryTs, exitTs } = trade
    const last = rounds.at(-1)
    if (last && entryTs < last.end) {
      last.end = Math.max(last.end, exitTs)
      last.trades.push(trade)
    } else rounds.push({ from: entryTs, end: exitTs, trades: [trade] })
  }
  return rounds
}

/** The trades of each round that has ended by `until`, by the moment that it ended. */
export const roundsOf = (
  trades: readonly BacktestTrade[],
  until: number
): Map<number, BacktestTrade[]> =>
  new Map(
    allRounds(trades).flatMap(({ end, trades: own }) =>
      end <= until ? [[end, own] as const] : []
    )
  )

/** The most contracts that it bought in one round. */
export const mostInRound = (trades: readonly BacktestTrade[]): number =>
  Math.max(
    0,
    ...allRounds(trades).map(({ trades: own }) =>
      own.reduce((sum, { qty }) => sum + qty / CONTRACT, 0)
    )
  )

/**
 * The trades as the days of a reading count them. A day is one observation, and a round that lasts longer than a
 * day is no more than one: all of it counts on the day that it ended. Otherwise one settlement that was bought on
 * three days would count three times.
 */
export const byRoundDay = (trades: readonly BacktestTrade[]): BacktestTrade[] =>
  allRounds(trades).flatMap(({ from, end, trades: own }) =>
    end - from > DAY ? own.map((one) => ({ ...one, entryTs: end })) : own
  )
