/**
 * The address of a contract type in this app: `/markets/btc-updown-15`. It is made from
 * the names in the one list of contract types (`@ktrader/kalshi/contract-kinds`), so a new
 * type there has a page of its own without another change, and no page names a series.
 */
import { BITCOIN_15M, BITCOIN_HOURLY } from "@ktrader/kalshi/coins"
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

/** A series of Kalshi's in an address: letters and digits, in small letters. */
const OTHER = /^kx[a-z0-9]{1,30}$/

/**
 * The contract type of an address. One that is in no list goes by its ticker, so that what a
 * bot once traded still has a page. Null for anything else.
 */
export const contractWith = (id: string): SeriesFacts | null =>
  BY_ID.get(id) ?? (OTHER.test(id) ? factsOf(id.toUpperCase()) : null)

export const contractPath = (facts: SeriesFacts): Route =>
  `/markets/${contractId(facts)}` as Route

/** "Bitcoin, 15-minute up or down". A series that is not in the list has only its ticker. */
export const contractName = ({ series, asset, kind }: SeriesFacts): string =>
  asset.id === series ? asset.name : `${asset.name}, ${kind.name.toLowerCase()}`

/** Whether this app shows live prices and odds of a contract type. The bots read the others by themselves. */
export const hasLiveOdds = ({ series }: Pick<SeriesFacts, "series">): boolean =>
  series === BITCOIN_15M.series || BITCOIN_HOURLY.some((one) => one === series)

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
