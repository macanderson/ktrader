/**
 * The forward judge for programs: what each admitted program did since its admission, by the bar of the
 * candidates (`watch/candidate.ts`). Only this proves.
 *
 * It uses the judge of the JSON rules as it is (`judgeMoment`), with a list of places of its own. Each of
 * the two lists keeps its promise by itself: of what it finds, at most the accepted share is false.
 *
 * It starts from the admission every time and keeps nothing between two days, so a witness that is given
 * the same days comes to the same answer or there is a dispute.
 *
 * A round is everything of a program in markets whose times overlap, and it is judged when the last of them has
 * closed. So no trade is left out because a shorter one beside it closed first. Markets that never stop
 * overlapping are one round that never ends: nothing is proven by it.
 */
import type { BacktestTrade, MarketBars } from "../backtest"
import type { Price } from "../units"
import { judgeMoment, startJudgedCandidate } from "../watch/candidate-judge"
import type { CandidateRound, JudgedCandidate } from "../watch/candidate-judge"
import { isFamily, momentsOf } from "./reading"

export interface ForwardCandidate {
  id: string
  key: string
  place: number
  admittedAt: number
  mostContracts: number
  /** What a contract has to make after fees, in price units. */
  line: Price
  /** The markets that it could trade since, and what it did in them. */
  markets: readonly Pick<MarketBars, "ticker" | "openTs" | "closeTs">[]
  trades: readonly BacktestTrade[]
}

/** The trades of each round, by the moment that it ends. */
function roundsOf(
  { markets, trades, admittedAt }: ForwardCandidate,
  until: number
): Map<number, BacktestTrade[]> {
  const inOrder = markets
    .filter(({ openTs }) => openTs >= admittedAt)
    .sort((a, b) => a.openTs - b.openTs)
  const made = new Map<string, BacktestTrade[]>()
  for (const trade of trades)
    made.set(trade.ticker, [...(made.get(trade.ticker) ?? []), trade])
  const groups: { end: number; tickers: Set<string> }[] = []
  for (const { ticker, openTs, closeTs } of inOrder) {
    const last = groups.at(-1)
    if (last && openTs < last.end) {
      last.end = Math.max(last.end, closeTs)
      last.tickers.add(ticker)
    } else groups.push({ end: closeTs, tickers: new Set([ticker]) })
  }
  return new Map(
    groups.flatMap(({ end, tickers }) =>
      end <= until
        ? [[end, [...tickers].flatMap((one) => made.get(one) ?? [])] as const]
        : []
    )
  )
}

export function judgeForward(
  candidates: readonly ForwardCandidate[],
  accepted: number,
  /** Every market that opened before this moment is in `markets`. A round that ends later may still grow. */
  until: number
): JudgedCandidate[] {
  const inOrder = [...candidates].sort((a, b) => a.place - b.place)
  let judged = inOrder.map(({ place, id, admittedAt }) =>
    startJudgedCandidate({ place, hash: id, ts: admittedAt }, null)
  )
  const books = new Map(
    inOrder.map((one) => {
      return [one.place, { ...one, rounds: roundsOf(one, until) }] as const
    })
  )
  const ideas = new Map(
    inOrder.map(({ place, key, trades }) => [
      place,
      { key, moments: momentsOf(trades) },
    ])
  )
  const isRepeat = (place: number, other: number): boolean => {
    const [one, two] = [ideas.get(place), ideas.get(other)]
    return !one || !two || isFamily(one, two)
  }
  const moments = new Set(
    [...books.values()].flatMap(({ rounds }) => [...rounds.keys()])
  )
  for (const ts of [...moments].sort((a, b) => a - b)) {
    const rounds = judged.flatMap(({ place }): CandidateRound[] => {
      const book = books.get(place)
      const trades = book?.rounds.get(ts)
      if (!book || !trades) return []
      const { line, mostContracts } = book
      return [{ place, line, mostOrders: mostContracts, trades }]
    })
    judged = judgeMoment(judged, rounds, ts, accepted, isRepeat)
  }
  return judged
}
