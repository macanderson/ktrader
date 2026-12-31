import { BAR_SERIES, type CoinNow } from "./model"

const QUARTER_MS = 900_000

type Numbers = Pick<CoinNow, "price" | "bid" | "ask" | "up"> &
  Partial<Pick<CoinNow, "isUnread">>

/** The coins that are not here have a price and nothing else. */
const NUMBERS: Readonly<Record<string, Numbers>> = {
  BTC: { price: 50_000, bid: 6_100, ask: 6_300, up: 0.64 },
  ETH: { price: 1_500, bid: 4_200, ask: 4_400, up: 0.38 },
  SOL: { price: 61, bid: 5_000, ask: 5_200, up: null },
  XRP: { price: 1.05, bid: null, ask: null, up: 0.91 },
  DOGE: { price: 0.1, bid: null, ask: null, up: null, isUnread: true },
}
const NOTHING: Numbers = { price: 20, bid: null, ask: null, up: null }

/** Made up, for browser tests: the contracts of the quarter hour that `now` is in. */
export const sampleCoins = (now: number): CoinNow[] =>
  BAR_SERIES.map(({ series, coin: { id, name } }) => ({
    ...{ series, id, name },
    ...{ isUnread: false, by: "ktrader" as const },
    closeTs: (Math.floor(now / QUARTER_MS) + 1) * QUARTER_MS,
    ...(NUMBERS[id] ?? NOTHING),
  }))
