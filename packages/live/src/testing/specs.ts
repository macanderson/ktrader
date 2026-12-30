/** Contracts for tests, with the names and spacings Kalshi really uses. */
import { WHOLE_CENTS } from "@ktrader/core"
import type { MarketSpec } from "@ktrader/core"
import type { UpDownSeries } from "@ktrader/kalshi/coins"
import { windowSpec as openWindow } from "@ktrader/kalshi/testing/markets"
import { formatEvent, formatMarket } from "@ktrader/kalshi/tickers"

const HOUR = 60 * 60_000

const COMMON = {
  capStrike: null,
  floorInclusive: true,
  bands: WHOLE_CENTS,
  fees: { kind: "quadratic", multiplier: 1 },
  shard: 2,
  status: "unopened",
  result: null,
  settledAt: null,
} as const

/**
 * The up-or-down contract that opens at `openTs`, as it is listed before then:
 * without a strike. Bitcoin's 15-minute one unless another series is named.
 */
export const windowSpec = (
  openTs: number,
  change: Partial<MarketSpec> = {},
  of?: UpDownSeries
): MarketSpec =>
  openWindow(openTs, { status: "unopened", floorStrike: null, ...change }, of)

export interface LadderOptions {
  closeTs: number
  openTs?: number
  /** Dollars between neighbors. */
  spacing?: number
  lowest?: number
  count?: number
}

/** The "above" and range contracts of one hour, `count` of each. */
export function hourSpecs({
  closeTs,
  openTs = closeTs - HOUR,
  spacing = 100,
  lowest = 45_000,
  count = 100,
}: LadderOptions): MarketSpec[] {
  const floors = Array.from({ length: count }, (_, i) => lowest + i * spacing)
  return floors.flatMap((floor): MarketSpec[] => {
    const above = {
      series: "KXBTCD",
      closeTs,
      strike: { kind: "above", floor: floor - 0.01 },
    } as const
    const range = {
      series: "KXBTC",
      closeTs,
      strike: { kind: "range", middle: floor + spacing / 2 },
    } as const
    return [
      {
        ...COMMON,
        ticker: formatMarket(above),
        eventTicker: formatEvent(above.series, closeTs),
        seriesTicker: above.series,
        kind: "above",
        title: `Bitcoin above $${floor}?`,
        label: `$${floor} or above`,
        openTs,
        closeTs,
        floorStrike: floor - 0.01,
        floorInclusive: false,
      },
      {
        ...COMMON,
        ticker: formatMarket(range),
        eventTicker: formatEvent(range.series, closeTs),
        seriesTicker: range.series,
        kind: "range",
        title: `Bitcoin between $${floor} and $${floor + spacing - 0.01}?`,
        label: `$${floor} to ${floor + spacing - 0.01}`,
        openTs,
        closeTs,
        floorStrike: floor,
        capStrike: floor + spacing - 0.01,
      },
    ]
  })
}
