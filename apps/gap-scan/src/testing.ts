/** Made-up events in the words that Kalshi uses. For tests. */
import type { ListedEvent, ListedMarket } from "./rules/lines"
import type { StrikeFields } from "./rules/strike"

export const START = Date.UTC(2027, 0, 4, 12)
export const HOUR = 3_600_000

export const market = (
  ticker: string,
  primary: string,
  strike: Partial<StrikeFields> = {},
  more: Partial<ListedMarket> = {}
): ListedMarket => ({
  ticker,
  primary,
  secondary: "",
  strike: { type: null, floor: null, cap: null, ...strike },
  closeTs: START + HOUR,
  payTs: START + HOUR,
  volume: 10,
  ...more,
})

export const event = (
  ticker: string,
  terms: string,
  markets: readonly ListedMarket[],
  more: Partial<ListedEvent> = {}
): ListedEvent => ({
  ticker,
  series: ticker.split("-")[0] ?? "",
  terms,
  fees: { kind: "quadratic", multiplier: 1 },
  isExclusive: false,
  markets,
  ...more,
})

const ETHER = (strike: string): string =>
  `If the simple average of the sixty seconds of CF Benchmarks' Ethereum Real-Time Index (ERTI) before 5 PM EST is ${strike} at 5 PM EST on Jan 4, 2027, then the market resolves to Yes.`

/** The levels of one hour of Ether: above 2999.99, above 3099.99 and so on. */
export const etherLevels = (levels: readonly number[]): ListedEvent =>
  event(
    "KXETHD-27JAN0417",
    "ETH",
    levels.map((level) =>
      market(
        `KXETHD-27JAN0417-T${String(level)}`,
        ETHER(`above ${String(level)}`),
        {
          type: "greater",
          floor: level,
        }
      )
    )
  )

/** The ranges of the same hour. */
export const etherRanges = (
  ranges: readonly (readonly [number, number])[]
): ListedEvent =>
  event(
    "KXETH-27JAN0417",
    "ETH",
    ranges.map(([from, to]) =>
      market(
        `KXETH-27JAN0417-B${String(from)}`,
        ETHER(`between ${String(from)}-${String(to)}`),
        { type: "between", floor: from, cap: to }
      )
    )
  )

const GAME =
  "the Sacramento vs Phoenix Pro Basketball game originally scheduled for Jan 4, 2027"

export const game = (): ListedEvent =>
  event(
    "KXNBAGAME-27JAN04SACPHX",
    "BASKETBALLGAMEWIN",
    ["Phoenix", "Sacramento"].map((who) =>
      market(
        `KXNBAGAME-27JAN04SACPHX-${who.slice(0, 3).toUpperCase()}`,
        `If ${who} wins ${GAME}, then the market resolves to Yes.`
      )
    ),
    { isExclusive: true }
  )

export const spread = (who: string, points: number): ListedEvent =>
  event("KXNBASPREAD-27JAN04SACPHX", "BASKETBALLSPREADS", [
    market(
      `KXNBASPREAD-27JAN04SACPHX-${who.slice(0, 3).toUpperCase()}${String(Math.ceil(points))}`,
      `If ${who} wins by more than ${String(points)} points in ${GAME}, then the market resolves to Yes.`,
      { type: "greater", floor: points }
    ),
  ])
