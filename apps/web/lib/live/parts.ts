/**
 * The parts of the desk that the pages read with `useDesk`. Each one holds only
 * what its page shows, so that a change anywhere else leaves the page alone.
 */
import { oldestQuoteAge } from "@ktrader/core/market"
import type {
  ContractView,
  Desk,
  FlowState,
  FlowStats,
  HourView,
  MarketSpec,
} from "@ktrader/core"
import { BITCOIN_15M, BITCOIN_HOURLY } from "@ktrader/kalshi/coins"

const [LEVELS, RANGES] = BITCOIN_HOURLY

/**
 * How many contracts of each series on the desk are worth buying after fees right now. By
 * their place on the desk and not by their tickers: practice data has tickers of its own.
 */
export function buysBySeries({
  current,
  next,
  hours,
}: Desk): Record<string, number> {
  const count = (views: readonly (ContractView | null)[]): number =>
    views.filter((view) => view?.score.verdict.kind === "trade").length
  return {
    [BITCOIN_15M.series]: count([current, next]),
    [LEVELS]: count(hours.flatMap(({ above }) => above)),
    [RANGES]: count(hours.flatMap(({ ranges }) => ranges)),
  }
}

/**
 * How long ago the oldest of these contracts' prices was last known to be right, in whole
 * seconds rounded up. Null when none has a price.
 */
export function oldestPrice(
  contracts: readonly Pick<ContractView, "quote">[],
  now: number
): number | null {
  const age = oldestQuoteAge(
    contracts.flatMap(({ quote }) => quote ?? []),
    now
  )
  return age === null ? null : Math.max(1, Math.ceil(age / 1_000))
}

/** "Every price was confirmed in the last 3 seconds." */
export const priceAgeWords = (seconds: number): string =>
  `Every price was confirmed in the last ${seconds === 1 ? "second" : `${seconds} seconds`}.`

/** When each listed hour ends, soonest first. */
export const hourCloses = ({ hours }: Desk): number[] =>
  hours.map(({ closeTs }) => closeTs)

/** The hour that ends at `closeTs`. When that one is gone or none was chosen, the one trading now. */
export const hourAt = (
  { hours }: Desk,
  closeTs: number | null
): HourView | null =>
  hours.find((hour) => hour.closeTs === closeTs) ?? hours[0] ?? null

/** Bitcoin now. It moves every second, so whoever reads it is drawn again every second. */
export const bitcoinPrice = ({ index }: Desk): number | null =>
  index?.value ?? null

/** The 15-minute contracts on the desk. One that ends with the hour can be part of a set of contradicting prices. */
export const windowSpecs = ({ current, next }: Desk): MarketSpec[] =>
  [current, next].flatMap((window) => (window ? [window.spec] : []))

/** The window that is trading now, and the money in it. */
export interface FlowWindow {
  ticker: string
  openTs: number
  closeTs: number
  /** Null while the trades are not known. `flowState` says why. */
  flow: { minute: FlowStats; five: FlowStats; all: FlowStats } | null
  /** Trades from before this moment are missing. Null when none are. */
  flowFrom: number | null
  flowState: FlowState
}

/** Null while no window is on the desk. */
export function flowWindow({ current }: Desk): FlowWindow | null {
  if (!current) return null
  const { spec, flow, flowFrom, flowState } = current
  const { ticker, openTs, closeTs } = spec
  return { ticker, openTs, closeTs, flow, flowFrom, flowState }
}
