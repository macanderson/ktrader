/**
 * What a market says of itself, in the form that the variables read (`@ktrader/core/variables/events`). Whoever feeds
 * them makes the facts here, a bot and a table of the past alike, or the two would not be equal.
 */
import type { MarketSpec } from "@ktrader/core"
import type { MarketFacts } from "@ktrader/core/variables/events"

import { seriesOf } from "./coins"
import { COINS, KALSHI_SERIES } from "./series-rows"

/** The decimals of a market that does not say: whole cents (`MarketSpec.decimals`). */
const CENTS = 2
/** `pricing/settlement.ts` of core: one reading a second over the last minute. */
const READINGS = 60

const COIN_BY_ID = new Map(COINS.map((one) => [one.id, one]))
const ASSET_OF = new Map(KALSHI_SERIES.map((one) => [one.series, one.asset]))

export function marketFacts(
  spec: Pick<
    MarketSpec,
    | "ticker"
    | "kind"
    | "openTs"
    | "closeTs"
    | "floorStrike"
    | "capStrike"
    | "floorInclusive"
    | "bands"
    | "fees"
    | "decimals"
  >,
  /** Each left out while nobody knows it. Never fill one in with what was learned later. */
  {
    listedTs = null,
    seriesSinceTs = null,
    event,
    before = null,
  }: {
    listedTs?: number | null
    seriesSinceTs?: number | null
    /** All contracts of its event. */
    event?: readonly Pick<MarketSpec, "floorStrike" | "capStrike">[]
    /** How the contract of its series ended that closed when this one opened. */
    before?: MarketFacts["before"]
  } = {}
): MarketFacts {
  const asset = ASSET_OF.get(seriesOf(spec.ticker))
  const coin = asset === undefined ? undefined : COIN_BY_ID.get(asset)
  // The channel of official readings carries this source alone.
  const isOfficial = coin?.source === "cfbenchmarks"
  return {
    kind: spec.kind,
    openTs: spec.openTs,
    closeTs: spec.closeTs,
    floorStrike: spec.floorStrike,
    capStrike: spec.capStrike,
    floorInclusive: spec.floorInclusive,
    bands: spec.bands,
    fees: spec.fees,
    decimals: spec.decimals ?? CENTS,
    index: isOfficial ? coin.index : null,
    averageSeconds: coin?.settlesOn === "average" ? READINGS : 1,
    listedTs,
    seriesSinceTs,
    eventStrikes:
      event
        ?.flatMap(
          ({ floorStrike, capStrike }) => floorStrike ?? capStrike ?? []
        )
        .sort((a, b) => a - b) ?? null,
    before,
  }
}
