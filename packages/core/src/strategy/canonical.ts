/**
 * One text for one strategy, and the hash that names it.
 *
 * Two bodies that trade the same because the engine rounds their prices to the same
 * numbers have the same text. So the order of the keys, a zero at the end or a
 * price of 2.9999999999 cents makes no new strategy.
 */
import { sha256 } from "./sha256"

/** All that is known of a body before its version has been looked at. */
export interface AnyBody {
  readonly schemaVersion: number
}

/** Decimals that the engine can tell apart, by the path of a field. */
type Decimals = Readonly<Record<string, number>>

/** Prices are typed in cents, and the engine counts hundredths of a cent. */
const CENTS = 2
/** Cash is typed in dollars, and the engine counts millionths. */
const DOLLARS = 6

/**
 * The rounding of each schema version. A published version never changes here: that
 * would change the hash of every body written at it. A new schema version gets an
 * entry of its own.
 *
 * A number that is not listed stays exactly as it is. Seconds and counts are whole
 * already. The engine compares moves of Bitcoin and standard deviations as they were
 * typed, so rounding them here would give two different strategies one name.
 */
const DECIMALS: Readonly<Record<number, Decimals>> = {
  1: {
    "entry.minEdge": CENTS,
    // Added later. No body before had this field, so no hash changed.
    "entry.maxEdge": CENTS,
    "entry.move": CENTS,
    "entry.dollars": DOLLARS,
    "filters.price.min": CENTS,
    "filters.price.max": CENTS,
    "filters.maxSpread": CENTS,
    "order.maxSlippage": CENTS,
    "order.offset": CENTS,
    "exit.target": CENTS,
    "exit.stop": CENTS,
    // Added later. No body before had this field, so no hash changed.
    "exit.stopLine": CENTS,
    "pace.moveBy": CENTS,
  },
}

/** A copy of the body with every number as the engine takes it. */
export function roundBody<T extends AnyBody>(body: T): T {
  const decimals = DECIMALS[body.schemaVersion]
  if (!decimals)
    throw new Error(
      `Nobody knows how schema version ${body.schemaVersion} is rounded.`
    )
  return rounded(body, "", decimals) as T
}

function rounded(value: unknown, path: string, decimals: Decimals): unknown {
  if (typeof value === "number") {
    const places = decimals[path]
    if (places === undefined) return value
    const scale = 10 ** places
    // Adding zero turns minus zero into zero.
    return Math.round(value * scale) / scale + 0
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return value
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      rounded(inner, path === "" ? key : `${path}.${key}`, decimals),
    ])
  )
}

/**
 * The one text of a body, at its own schema version: JSON without spaces, the keys
 * of every object in order, and the numbers rounded. It can be read back as it is.
 */
export const canonicalText = (body: AnyBody): string =>
  sortedJson(roundBody(body))

/**
 * The name of what a body says: SHA-256 of its canonical text, in 64 hexadecimal
 * digits. A body is hashed as it was written and never as a later version reads it,
 * so the hash stays the same for good.
 */
export const contentHash = (body: AnyBody): string =>
  sha256(canonicalText(body))

/** JSON without spaces and with the keys in order, so that it says the same after Postgres has kept it as `jsonb`. */
export function sortedJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return JSON.stringify(value)
  if (typeof value === "number") {
    // JSON would write null, and then two broken bodies would share a hash.
    if (!Number.isFinite(value))
      throw new Error("A number without an end cannot be written down.")
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(",")}]`
  if (typeof value === "object")
    return `{${Object.entries(value)
      // A field that is not set is the same as one that is not there.
      .filter(([, inner]) => inner !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, inner]) => `${JSON.stringify(key)}:${sortedJson(inner)}`)
      .join(",")}}`
  throw new Error(`A ${typeof value} cannot be written down.`)
}
