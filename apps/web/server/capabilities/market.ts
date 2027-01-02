/** The readers of the market: contracts, Bitcoin, odds, order flow and news. */
import { endingOf, type ParentOrder } from "@ktrader/core"
import type { TierTotal } from "@ktrader/db"
import {
  BITCOIN,
  BITCOIN_HOURLY,
  coinOf,
  UPDOWN_SERIES,
} from "@ktrader/kalshi/coins"
import type { MarketRow } from "@ktrader/kalshi/rest"
import { nextEvents } from "@ktrader/kalshi/tickers"
import { loadRecentJournal } from "@ktrader/live/jobs/readers"
import {
  isSealedSpec,
  isSealedTicker,
  SEALED_WORDS,
  sealedNote,
} from "@ktrader/live/jobs/seal"
import { eventsAround } from "@ktrader/live/listing"

import {
  flowHistoryReading,
  quarterOf,
  readFlowHistory,
} from "../../app/flow/history"
import { readNews } from "../../app/news/load"

import { NO_SIGNALS } from "../storage"

import { no, type Readers, yes } from "./handler"
import {
  NO_SUCH_COIN,
  at,
  inCents,
  inContracts,
  inDollars,
  inPercent,
  contractWords,
  plainEnding,
} from "./plain"

const MINUTE = 60_000
/** An hourly event has over a hundred contracts. The ones near the price are those that matter. */
const MOST_CONTRACTS = 24
/** The series of a coin's up-or-down contracts, or one of Bitcoin's hourly ladders. Null where Kalshi has none that is followed. */
function seriesOf(kind: "updown" | "above" | "range", coin: string) {
  const updown = UPDOWN_SERIES.find((one) => one.coin.id === coin)
  if (kind === "updown") return updown && { of: updown }
  const hourly = BITCOIN_HOURLY[kind === "above" ? 0 : 1]
  return coin === BITCOIN.id && hourly ? { hourly } : undefined
}

/** The Friday 5 PM event opens a week and an hour before it closes. No hourly event is open for longer. */
const HOURS_AHEAD = 7 * 24 + 1

const plainMarket = ({ spec, quote, volume, openInterest }: MarketRow) => ({
  ticker: spec.ticker,
  contract: contractWords(spec),
  floorStrike: spec.floorStrike,
  capStrike: spec.capStrike,
  yesBidCents: inCents(quote.bid),
  yesAskCents: inCents(quote.ask),
  volume: inContracts(volume),
  openInterest: inContracts(openInterest),
  status: spec.status,
  closes: at(spec.closeTs),
})

const middle = ({ quote: { bid, ask } }: MarketRow): number =>
  ((bid ?? 0) + (ask ?? 10_000)) / 2
const HALF = 5_000

const plainTotal = (one: TierTotal) => ({
  size: one.tier,
  markets: one.markets,
  orders: one.orders,
  boughtYesDollars: inDollars(one.yes),
  boughtNoDollars: inDollars(one.no),
  profitDollars: inDollars(one.profit),
  centsAfterOneMinute: inCents(one.after60s),
})
const plainBigOrder = (one: ParentOrder) => ({
  ticker: one.ticker,
  time: at(one.ts),
  bought: one.taker,
  size: one.tier,
  contracts: inContracts(one.qty),
  costDollars: inDollars(one.cost),
  averageCents: inCents(one.avgPrice),
  secondsToClose: Math.round(one.msToClose / 1_000),
})

export const marketReaders: Pick<
  Readers,
  | "markets_list"
  | "market_read"
  | "coin_history"
  | "signals_now"
  | "flow_history"
  | "news_read"
> = {
  async markets_list({ coin, kind, events }, { tools }) {
    const now = tools.now()
    if (coinOf(coin) === null) return no(404, "no_coin", NO_SUCH_COIN)
    const asked = seriesOf(kind, coin)
    if (!asked)
      return no(
        404,
        "no_series",
        "Hourly contracts are followed for Bitcoin only. Ask for updown."
      )
    // `eventsAround` leaves out the hourly events that close later than the next one or two.
    const around = asked.hourly
      ? nextEvents(asked.hourly, now, HOURS_AHEAD)
      : eventsAround(now, asked.of).filter(
          ({ series }) => series === asked.of.series
        )
    const open = around
      .filter(({ openTs, closeTs }) => openTs <= now && closeTs > now)
      .sort((a, b) => a.closeTs - b.closeTs)
      .slice(0, events)
    const found = await Promise.all(
      open.map(({ eventTicker }) => tools.rest.event(eventTicker))
    )
    return yes({
      time: at(now),
      events: found.map(({ ticker, title, markets }) => ({
        event: ticker,
        title,
        contracts: markets.length,
        // The nearest to even odds, and then in the order of their strikes.
        nearest: markets
          .toSorted(
            (a, b) => Math.abs(middle(a) - HALF) - Math.abs(middle(b) - HALF)
          )
          .slice(0, MOST_CONTRACTS)
          .sort((a, b) => (a.spec.floorStrike ?? 0) - (b.spec.floorStrike ?? 0))
          .map(plainMarket),
      })),
    })
  },

  async market_read({ ticker, trades }, { tools }) {
    if (isSealedTicker(ticker, tools.now(), "agent"))
      return no(403, "sealed", SEALED_WORDS)
    const [[market], [book], prints] = await Promise.all([
      tools.rest.markets({ tickers: [ticker] }),
      tools.rest.books([ticker]),
      trades === 0 ? [] : tools.rest.trades(ticker, { max: trades }),
    ])
    if (!market)
      return no(404, "no_market", `Kalshi has no contract called ${ticker}.`)
    if (isSealedSpec(market.spec, tools.now(), "agent"))
      return no(403, "sealed", SEALED_WORDS)
    const side = (levels: { price: number; qty: number }[] = []) =>
      levels.slice(0, 15).map(({ price, qty }) => ({
        yesPriceCents: inCents(price),
        contracts: inContracts(qty),
      }))
    return yes({
      time: at(tools.now()),
      ...plainMarket(market),
      result: plainEnding(endingOf(market.spec)),
      book: { yesBids: side(book?.bids), yesAsks: side(book?.asks) },
      trades: prints
        .slice(-trades)
        .reverse()
        .map((print) => ({
          time: at(print.ts),
          bought: print.taker,
          yesPriceCents: inCents(print.price),
          contracts: inContracts(print.qty),
        })),
    })
  },

  async coin_history({ coin, minutes, stepMinutes }, { tools }) {
    const now = tools.now()
    const followed = coinOf(coin)
    if (followed === null) return no(404, "no_coin", NO_SUCH_COIN)
    const { closes, statuses } = await tools.history(now, followed)
    const inside = closes.filter(({ ts }) => ts >= now - minutes * MINUTE)
    const newest = closes.at(-1)
    const step = stepMinutes * MINUTE
    // The last close of every step, and the newest one there is.
    const steps = inside.filter(
      ({ ts }, index) =>
        index === inside.length - 1 ||
        Math.floor(ts / step) !==
          Math.floor((inside[index + 1]?.ts ?? 0) / step)
    )
    const prices = inside.map(({ close }) => close)
    return yes({
      coin,
      now: newest && { time: at(newest.ts), dollars: newest.close },
      lowest: prices.length > 0 ? Math.min(...prices) : null,
      highest: prices.length > 0 ? Math.max(...prices) : null,
      prices: steps.map(({ ts, close }) => ({ time: at(ts), dollars: close })),
      problems: statuses.flatMap(({ error }) => error ?? []),
    })
  },

  async signals_now({ minutes }, { tools }) {
    const now = tools.now()
    const from = await tools.signals()
    if (!from) return no(403, "not_allowed", NO_SIGNALS)
    const { entries, ts } = await loadRecentJournal(
      from.store,
      now,
      "agent",
      minutes
    )
    // Newest first, so the first one of each contract is the one that counts.
    const seen = new Set<string>()
    const signals = entries
      .map(({ prediction }) => prediction)
      .filter(({ ticker, closeTs }) => {
        if (closeTs <= now || seen.has(ticker)) return false
        seen.add(ticker)
        return true
      })
      .map((one) => ({
        ticker: one.ticker,
        contract: contractWords(one),
        floorStrike: one.floorStrike,
        capStrike: one.capStrike,
        written: at(one.ts),
        closes: at(one.closeTs),
        ktraderPercent: inPercent(one.model),
        kalshiPercent: inPercent(one.market),
        blendedPercent: inPercent(one.blended),
        yesBidCents: inCents(one.bid),
        yesAskCents: inCents(one.ask),
        call:
          one.verdict.kind === "trade"
            ? {
                buy: one.verdict.side,
                atCents: inCents(one.verdict.price),
                worthUpToCents: inCents(one.verdict.maxPrice),
                expectedCentsAContract: inCents(one.verdict.edge),
                contracts: one.verdict.contracts,
              }
            : { wait: one.verdict.reason },
      }))
    return yes({
      time: at(now),
      newest: at(ts),
      storage: tools.store.kind,
      signals,
    })
  },

  async flow_history(_, { tools }) {
    const signals = await tools.signals()
    if (!signals) return no(403, "not_allowed", NO_SIGNALS)
    const read = await flowHistoryReading(async () => {
      const db = await signals.openDb()
      return (
        db &&
        readFlowHistory(db, signals.store, quarterOf(tools.now()), "agent")
      )
    })
    if (read.state === "missing")
      return no(503, "no_database", "No database is connected.")
    if (read.state === "unreachable")
      return no(503, "unreachable", "The database did not answer.")
    const { from, totals, days, whales } = read.history
    return yes({
      since: at(from),
      ...sealedNote(),
      totals: totals.map(plainTotal),
      days: days.map((one) => ({ day: one.day, ...plainTotal(one) })),
      biggestOrders: whales.map(plainBigOrder),
    })
  },

  async news_read(_, { tools }) {
    const read = await readNews(tools.store)
    if (read.state === "unreachable")
      return no(503, "unreachable", "File storage did not answer.")
    if (read.state === "empty") return yes({ events: [], headlines: [] })
    const { events, items, sources } = read.page
    return yes({
      time: at(tools.now()),
      events: events.map((one) => ({
        title: one.title,
        time: at(one.ts),
        isExact: one.exact,
        impact: one.impact,
        noNewTradesFrom: at(one.quietFrom),
        noNewTradesUntil: at(one.quietTo),
      })),
      headlines: items.slice(0, 40).map((one) => ({
        title: one.title,
        time: at(one.ts),
        source: one.source,
        impact: one.impact,
        url: one.url,
      })),
      problems: sources.flatMap(({ error }) => error ?? []),
    })
  },
}
