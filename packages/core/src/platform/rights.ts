/**
 * What ktrader may do with the data of each source. Without a right on record the
 * answer is no: nothing goes on sale and no field is sent to a customer.
 */
import type { ContractType } from "./contract-type"

/** The sources that a contract type may use. A source that is not listed here cannot be used at all. */
export const SOURCES = [
  "kalshi",
  /** The official index, as Kalshi relays it. */
  "cf-benchmarks",
  /** The prices of currencies, metals, oil, yields and stock indexes, as Kalshi relays them. A right for Kalshi's own data does not cover them. */
  "pyth",
  "kraken",
  "bitstamp",
] as const
export type SourceId = (typeof SOURCES)[number]

/**
 * - `internal`: to read the data and work with it inside ktrader.
 * - `derived`: to give customers numbers that were worked out from it.
 * - `display`: to show customers the data itself.
 *
 * None of them includes another one.
 */
export type SourceUse = "internal" | "derived" | "display"

export interface SourceRight {
  source: SourceId
  use: SourceUse
  /** The first moment without the right. Null when it has no end. */
  untilTs: number | null
  /** The document that gives the right. One without a document does not count. */
  evidence: string
}

const WORDS: Readonly<Record<SourceUse, string>> = {
  internal: "use data",
  derived: "sell numbers worked out from data",
  display: "show customers data",
}

/** Why the data behind a contract type may not be used this way now, in one sentence. Null when it may. */
export function rightsProblem(
  { name, sources }: Pick<ContractType, "name" | "sources">,
  rights: readonly SourceRight[],
  use: SourceUse,
  now: number
): string | null {
  if (sources.length === 0) return `${name} does not name its sources.`
  const missing = sources.find(
    (source) =>
      !rights.some(
        (right) =>
          right.source === source &&
          right.use === use &&
          (right.untilTs === null || now < right.untilTs) &&
          right.evidence.trim() !== ""
      )
  )
  return missing === undefined
    ? null
    : `${name} has no valid right to ${WORDS[use]} from ${missing}.`
}
