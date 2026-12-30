/**
 * What the contracts of a series are, for whoever groups or names them: their
 * class, their asset and their kind with its length. Read from the one list
 * (`series-rows.ts`), so a new row there shows up wherever this is asked. Safe in
 * the browser.
 *
 * Every ticker gets an answer. The class and the kind of a series that is not in the
 * list are "Unknown", and its asset keeps the ticker for a name. So its trades still
 * count, the parts of a sum still make the whole, and none is taken for Bitcoin's.
 */
import { seriesOf } from "./coins"
import { ASSETS, CLASSES, COINS, KALSHI_SERIES } from "./series-rows"
import type { ClassId, KalshiSeries } from "./series-rows"

/** One of the values that contracts are grouped by. */
export interface Named {
  /** Stands in addresses and in what an agent asks for: "crypto", "BTC", "updown-15". */
  id: string
  /** What a person reads. */
  name: string
}

/** What the contracts of one series are. */
export interface SeriesFacts {
  series: string
  class: Named
  asset: Named
  /** What the contracts ask, with their length: "15-minute up or down". */
  kind: Named
}

/** The class and the kind of a series that is not in the list. */
export const UNKNOWN: Named = { id: "unknown", name: "Unknown" }

const LENGTHS: Readonly<Record<number, string>> = {
  60: "Hourly",
  1440: "Daily",
}

const ASKS: Readonly<Record<KalshiSeries["kind"], string>> = {
  updown: "up or down",
  above: "levels",
  range: "ranges",
}

const kindOf = ({ kind, minutes }: KalshiSeries): Named => ({
  id: `${kind}-${minutes}`,
  name: `${LENGTHS[minutes] ?? `${minutes}-minute`} ${ASKS[kind]}`,
})

const CLASS_OF = new Map<ClassId, Named>(CLASSES.map((one) => [one.id, one]))

/** A coin has no class of its own in the list: it is what makes it a coin. */
const ASSET_OF = new Map<string, Pick<SeriesFacts, "class" | "asset">>(
  [
    ...COINS.map(({ id, name }) => ({ id, name, class: "crypto" as const })),
    ...ASSETS,
  ].map(({ id, name, class: of }) => [
    id,
    { asset: { id, name }, class: CLASS_OF.get(of) ?? UNKNOWN },
  ])
)

/** Every series of the list, in its order. */
export const SERIES_FACTS: readonly SeriesFacts[] = KALSHI_SERIES.map((row) => {
  const of = ASSET_OF.get(row.asset)
  if (of === undefined)
    throw new Error(
      `series-rows.ts has no asset ${row.asset}, which ${row.series} names.`
    )
  return { series: row.series, ...of, kind: kindOf(row) }
})

const FACTS = new Map(SERIES_FACTS.map((one) => [one.series, one]))

/** What a series, an event or a market is about, read off its ticker. */
export function factsOf(ticker: string): SeriesFacts {
  const series = seriesOf(ticker)
  return (
    FACTS.get(series) ?? {
      series,
      class: UNKNOWN,
      asset: { id: series, name: series },
      kind: UNKNOWN,
    }
  )
}

/** The place of a series in the list. One that is not in it comes last. */
export function placeOf(ticker: string): number {
  const at = SERIES_FACTS.findIndex(({ series }) => series === seriesOf(ticker))
  return at < 0 ? SERIES_FACTS.length : at
}
