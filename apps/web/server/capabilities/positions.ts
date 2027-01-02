/** `bot_positions`: what a bot holds with both sides of each market, in the units that a person says. Reads what `GET /api/bot/marks` reads. */
import type { Side } from "@ktrader/core"

import { createMarketsReader, readPositionMarks } from "../../app/api/bot/marks"
import type { PositionMark, SideBook, StrikeGap } from "../../app/bot/marks"
import { tickerName } from "../../lib/records"

import { type Readers, yes } from "./handler"
import { at, inCents, inContracts, inDollars } from "./plain"

const plainSide = ({ bid, ask, bids, asks }: SideBook) => ({
  bidCents: inCents(bid),
  askCents: inCents(ask),
  bids: { prices: bids.levels, contracts: inContracts(bids.qty) },
  asks: { prices: asks.levels, contracts: inContracts(asks.qty) },
})

const plainGap = (gap: StrikeGap | null) =>
  gap && {
    strikeDollars: gap.level,
    dollars: Math.round(gap.dollars * 1e6) / 1e6,
    percent: Math.round(gap.share * 1e6) / 1e4,
    sideThatWinsIfItStays: gap.side,
  }

const plainMark = ({ worth, sides, strike, entry, ...mark }: PositionMark) => ({
  ticker: mark.ticker,
  contract: tickerName(mark.ticker),
  side: worth.side satisfies Side,
  contracts: inContracts(worth.qty),
  paidCentsEach: Math.round(worth.entry) / 100,
  paidDollars: inDollars(Math.round(worth.entry * worth.qty)),
  yes: sides && plainSide(sides.yes),
  no: sides && plainSide(sides.no),
  coin: mark.coin,
  coinDollarsNow: mark.spot,
  strike: strike && {
    yesWinsFromDollars: strike.floor,
    yesWinsUpToDollars: strike.cap,
    yesWinsOnTheFloorItself: strike.floorInclusive ?? true,
  },
  distanceNow: plainGap(mark.gap),
  atTheBuy: entry && {
    time: at(entry.ts),
    coinDollars: Math.round(entry.spot * 1e6) / 1e6,
    distance: plainGap(entry.gap),
  },
  sellsForCents: inCents(worth.exit),
  ifSoldNowDollars: inDollars(worth.ifSold),
  ifItWinsDollars: inDollars(worth.ifWon),
  ifItLosesDollars: inDollars(worth.ifLost),
  closes: at(mark.closeTs),
})

export const positionReaders: Pick<Readers, "bot_positions"> = {
  async bot_positions({ bot }, { tools }) {
    const listed = await tools.listedBot(bot)
    if (!listed.ok) return listed
    const { rest } = tools
    const answer = await readPositionMarks(
      listed.value,
      createMarketsReader({
        specs: async (tickers) =>
          (await rest.markets({ tickers: [...tickers] })).map(
            ({ spec }) => spec
          ),
        books: (tickers) => rest.books([...tickers]),
        prices: tools.coinPrices,
      })
    )
    if (!answer.ok) return answer
    const { now, marks, problems } = answer.value
    return yes({ time: at(now), positions: marks.map(plainMark), problems })
  },
}
