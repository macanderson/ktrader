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
 * A round is everything of a program that closes at one moment. A trade that began before the last round
 * had closed is left out of it: that is known when the trade begins, so it takes no bad rounds out.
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

export function judgeForward(
  candidates: readonly ForwardCandidate[],
  accepted: number
): JudgedCandidate[] {
  const inOrder = [...candidates].sort((a, b) => a.place - b.place)
  let judged = inOrder.map(({ place, id, admittedAt }) =>
    startJudgedCandidate({ place, hash: id, ts: admittedAt }, null)
  )
  const books = new Map(
    inOrder.map((one) => {
      const closes = new Map<string, number>()
      const rounds = new Map<number, BacktestTrade[]>()
      for (const { ticker, openTs, closeTs } of one.markets) {
        if (openTs < one.admittedAt) continue
        closes.set(ticker, closeTs)
        if (!rounds.has(closeTs)) rounds.set(closeTs, [])
      }
      for (const trade of one.trades)
        rounds.get(closes.get(trade.ticker) ?? NaN)?.push(trade)
      return [one.place, { ...one, rounds }] as const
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
    const rounds = judged.flatMap(({ place, last }): CandidateRound[] => {
      const book = books.get(place)
      const all = book?.rounds.get(ts)
      if (!book || !all) return []
      const { line, mostContracts } = book
      const trades = all.filter(({ entryTs }) => entryTs >= (last ?? 0))
      return [{ place, line, mostOrders: mostContracts, trades }]
    })
    judged = judgeMoment(judged, rounds, ts, accepted, isRepeat)
  }
  return judged
}
