/**
 * The address of a contract type in this app: `/markets/btc-updown-15`. It is made from
 * the names in the one list of contract types (`@ktrader/kalshi/contract-kinds`), so a new
 * type there has a page of its own without another change, and no page names a series.
 */
import {
  factsOf,
  type Named,
  SERIES_FACTS,
  type SeriesFacts,
} from "@ktrader/kalshi/contract-kinds"
import type { Route } from "next"

/** "btc-updown-15". A series that is not in the list goes by its ticker. */
export const contractId = ({ series, asset, kind }: SeriesFacts): string =>
  (asset.id === series ? series : `${asset.id}-${kind.id}`).toLowerCase()

const BY_ID = new Map(SERIES_FACTS.map((facts) => [contractId(facts), facts]))

/** The contract type of an address. Null for one that is in no list: `traded` are the series that a bot has traded besides. */
export function contractWith(
  id: string,
  traded: readonly string[] = []
): SeriesFacts | null {
  const other = traded.find((series) => series.toLowerCase() === id)
  return BY_ID.get(id) ?? (other === undefined ? null : factsOf(other))
}

export const contractPath = (facts: SeriesFacts): Route =>
  `/markets/${contractId(facts)}` as Route

/** "Bitcoin, 15-minute up or down". A series that is not in the list has only its ticker. */
export const contractName = ({ series, asset, kind }: SeriesFacts): string =>
  asset.id === series ? asset.name : `${asset.name}, ${kind.name.toLowerCase()}`

/** The members of each asset class, both in the order that they came in. */
export function byClass<T>(
  all: readonly T[],
  factsOfOne: (one: T) => SeriesFacts
): { of: Named; members: T[] }[] {
  const groups = new Map<string, { of: Named; members: T[] }>()
  for (const one of all) {
    const { class: of } = factsOfOne(one)
    const known = groups.get(of.id)
    if (known) known.members.push(one)
    else groups.set(of.id, { of, members: [one] })
  }
  return [...groups.values()]
}
