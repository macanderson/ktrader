/** The page of one strategy: `/strategies/learned-odds@2` for a version of the catalog, and `/strategies/<name>` with a name of `names.ts` for any other. */
import {
  type CatalogVersion,
  findVersion,
} from "@ktrader/core/strategy/catalog"
import type { Route } from "next"

import { versionWith } from "../bot/words"
import type { StrategyRef } from "./names"

const VERSION = "version:"

export const strategyPath = (ref: StrategyRef): Route =>
  `/strategies/${encodeURIComponent(
    ref.startsWith(VERSION) ? ref.slice(VERSION.length) : ref
  ).replace(/%40/g, "@")}` as Route

/** The page of the version with this `bodyHash`. Null for a rule that is in no catalog. */
export function versionPath(hash: string): Route | null {
  const version = versionWith(hash)
  return version ? strategyPath(`version:${version.id}`) : null
}

/** The name behind the last part of such an address, as the address has it. It can still name nothing. */
export function refInPath(part: string): string {
  let name: string
  try {
    name = decodeURIComponent(part)
  } catch {
    return part
  }
  return name.includes(":") ? name : `${VERSION}${name}`
}

/** The version of the catalog behind such an address. Null for any other rule, and for none. */
export function versionInPath(part: string): CatalogVersion | null {
  const ref = refInPath(part)
  return ref.startsWith(VERSION) ? findVersion(ref.slice(VERSION.length)) : null
}
