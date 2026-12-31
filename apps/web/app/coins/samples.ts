import type { CoinNow } from "./model"

/** Made up, for browser tests. */
export const SAMPLE_COINS: CoinNow[] = [
  ["KXBTC15M", "BTC", "Bitcoin", 50_000, 6_100, 6_300, 0.64],
  ["KXETH15M", "ETH", "Ethereum", 1_500, 4_200, 4_400, 0.38],
  ["KXSOL15M", "SOL", "Solana", 61, 5_000, 5_200, null],
  ["KXXRP15M", "XRP", "XRP", 1.05, null, null, 0.91],
].map(
  ([series, id, name, price, bid, ask, up]) =>
    ({ series, id, name, price, bid, ask, up }) as CoinNow
)
