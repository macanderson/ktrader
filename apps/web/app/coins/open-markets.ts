/**
 * The list under the chip of the bar at the top: which markets are active, and what is known
 * about each. Pure: the time and everything that was read are arguments.
 *
 * "Currently active" is every contract that is open for trading right now of a series this app
 * follows by itself:
 *
 * - The open 15-minute contract of every followed coin, whether or not a rule was tested on it or
 *   a bot trades it now (`BAR_SERIES`). What the bots trade is on the dashboard.
 * - Of each of Bitcoin's hourly ladders one contract, the one nearest to the price. A ladder has
 *   dozens, and all but a few are as good as decided. Its page has them all.
 *
 * Left out are the series that the app only knows by name, such as those of stock indexes: nothing
 * here reads their timetable, so nobody could say whether they are open.
 */
import type { ContractView, Desk, HourView, MarketSpec } from "@ktrader/core"
import { callNow } from "@ktrader/core/call-now"
import { BITCOIN_15M, BITCOIN_HOURLY } from "@ktrader/kalshi/coins"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { currentWindow, nextEvents } from "@ktrader/kalshi/tickers"

import { BAR_SERIES, type CoinNow } from "./model"

export interface OpenMarket {
  series: string
  /** "Ethereum". */
  name: string
  kind: MarketSpec["kind"]
  /** What the coin costs, in dollars. Null while nobody knows, and for the hourly contracts. */
  price: number | null
  /** The hourly contract that stands for its ladder. Null for a 15-minute contract, and until it is known. */
  spec: MarketSpec | null
  /** `asking`: not read yet. `unread`: it could not be read just now. */
  state: "asking" | "read" | "unread"
  bid: CoinNow["bid"]
  ask: CoinNow["ask"]
  up: CoinNow["up"]
  by: CoinNow["by"]
}

/** Contracts of one kind, which all close at the same time. */
export interface OpenGroup {
  /** "15-minute up or down". */
  name: string
  closeTs: number
  markets: OpenMarket[]
}

const NOTHING = { bid: null, ask: null, up: null, by: "ktrader" } as const

/** The quote and the odds of a contract that this browser reads by itself. */
function numbersOf(
  view: ContractView
): Pick<CoinNow, "bid" | "ask" | "up" | "by" | "isUnread"> {
  const { quote } = view
  const call = callNow(view)
  return {
    bid: quote?.bid ?? null,
    ask: quote?.ask ?? null,
    // The engine drops a quote that has gone old, so none at all means that Kalshi is quiet.
    isUnread: quote === null,
    up: call && (call.side === "yes" ? call.odds : 1 - call.odds),
    by: call?.by ?? "ktrader",
  }
}

/** Bitcoin's 15-minute contract as this browser reads it by itself. Null while it has none. */
export function bitcoinOf(desk: Desk | null): CoinNow | null {
  if (!desk?.current) return null
  const { series, coin } = BITCOIN_15M
  return {
    ...{ series, id: coin.id, name: coin.name },
    price: desk.index?.value ?? null,
    closeTs: desk.current.spec.closeTs,
    ...numbersOf(desk.current),
  }
}

/**
 * Bitcoin's 15-minute contract from both sources: this browser's own, which is newer, and the
 * server's while the browser has no quote. Null until one of them has said something.
 */
export function bitcoinNow(
  desk: Desk | null,
  coins: readonly CoinNow[] | null
): CoinNow | null {
  const own = bitcoinOf(desk)
  if (own && !own.isUnread) return own
  const told = coins?.find(({ series }) => series === BITCOIN_15M.series)
  return told && !told.isUnread ? told : (own ?? told ?? null)
}

/** The contract nearest to the price. Without a price, the one in the middle of the ladder. */
function nearest(
  views: readonly ContractView[],
  price: number | null
): ContractView | null {
  if (price === null) return views[Math.floor(views.length / 2)] ?? null
  const away = ({ spec: { floorStrike, capStrike } }: ContractView): number => {
    const from = floorStrike ?? capStrike
    const to = capStrike ?? floorStrike
    return from === null || to === null
      ? Infinity
      : Math.abs((from + to) / 2 - price)
  }
  return views.reduce<ContractView | null>(
    (best, one) => (best === null || away(one) < away(best) ? one : best),
    null
  )
}

const hourlyOf = (
  series: string,
  view: ContractView | null,
  hasDesk: boolean
): OpenMarket => {
  const { isUnread, ...numbers } = view
    ? numbersOf(view)
    : { ...NOTHING, isUnread: hasDesk }
  return {
    ...{ series, name: factsOf(series).asset.name, price: null },
    kind: series === BITCOIN_HOURLY[0] ? "above" : "range",
    spec: view?.spec ?? null,
    state: isUnread ? "unread" : view ? "read" : "asking",
    ...numbers,
  }
}

/** Everything that is active at `now`. Groups without a market are left out. */
export function openMarkets({
  now,
  desk,
  coins,
  isOld,
  isPractice,
}: {
  now: number
  desk: Desk | null
  /** What the server said last. Null until it has. */
  coins: readonly CoinNow[] | null
  /** The server could not be asked just now. */
  isOld: boolean
  /** Made-up prices are Bitcoin's alone. The other coins are then left out. */
  isPractice: boolean
}): OpenGroup[] {
  // An answer that cannot be renewed may be about prices of long ago.
  const told = isOld ? null : coins
  const bitcoin = bitcoinNow(desk, told)
  const windows = BAR_SERIES.flatMap((of) => {
    const isBitcoin = of === BITCOIN_15M
    if (isPractice && !isBitcoin) return []
    const coin = isBitcoin
      ? bitcoin
      : (told?.find(({ series }) => series === of.series) ?? null)
    // The timetable is known without a feed. In practice mode the market also runs while Kalshi rests.
    const own = isBitcoin ? (desk?.current?.spec.closeTs ?? 0) : 0
    const closeTs = own > now ? own : currentWindow(now, of)?.closeTs
    if (closeTs === undefined) return []
    // What was said about the contract before this one says nothing about this one.
    const about = coin?.closeTs === closeTs ? coin : null
    const market: OpenMarket = {
      ...{ series: of.series, name: of.coin.name, kind: "updown", spec: null },
      ...NOTHING,
      ...(about && { bid: about.bid, ask: about.ask }),
      ...(about && { up: about.up, by: about.by }),
      price: coin?.price ?? null,
      state: about
        ? about.isUnread
          ? "unread"
          : "read"
        : isOld
          ? "unread"
          : "asking",
    }
    return [{ closeTs, market }]
  })
  const hour: HourView | null =
    desk?.hours.find(({ closeTs }) => closeTs > now) ?? null
  const ladders = BITCOIN_HOURLY.flatMap((series) => {
    const listed = nextEvents(series, now, 1)[0]
    const closeTs =
      hour?.closeTs ?? (listed && listed.openTs <= now ? listed.closeTs : null)
    if (closeTs === null) return []
    const views = hour?.[series === BITCOIN_HOURLY[0] ? "above" : "ranges"]
    const view = nearest(views ?? [], desk?.index?.value ?? null)
    return [{ closeTs, market: hourlyOf(series, view, desk !== null) }]
  })
  const groups: OpenGroup[] = []
  for (const { closeTs, market } of [...windows, ...ladders]) {
    const name = factsOf(market.series).kind.name
    const group = groups.find(
      (one) => one.name === name && one.closeTs === closeTs
    )
    if (group) group.markets.push(market)
    else groups.push({ name, closeTs, markets: [market] })
  }
  return groups
}
