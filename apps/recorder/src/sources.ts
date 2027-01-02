/**
 * Where a recorded price may come from. Kraken, Bitstamp, Coinbase with its US
 * futures exchange, and Kalshi itself, and nobody else: see "Price sources" in
 * AGENTS.md. Add a name to `VENUES` together with its feed. The terms of Gemini,
 * Crypto.com and Bullish rule out what this project does with prices, so their
 * data is refused here in code, when a feed is set up, when a line is written
 * and when a file is read.
 */

/** The only exchanges whose prices may be recorded. */
export const VENUES = [
  "kraken",
  "bitstamp",
  "coinbase",
  "coinbase-derivatives",
] as const
export type Venue = (typeof VENUES)[number]

/** Never record or read these. A name or an address that contains one of them is refused. */
export const FORBIDDEN_SOURCES = [
  "gemini",
  "crypto.com",
  "cryptocom",
  "bullish",
] as const

/** A feed was pointed at a source this project may not use. */
export class ForbiddenSourceError extends Error {
  override readonly name = "ForbiddenSourceError"
}

/** The forbidden source a name or an address belongs to. Null when it is none of them. */
export function forbiddenIn(text: string): string | null {
  const plain = text.toLowerCase()
  return FORBIDDEN_SOURCES.find((source) => plain.includes(source)) ?? null
}

export const isVenue = (name: string): name is Venue =>
  VENUES.some((venue) => venue === name)

/** Throws unless prices may be taken from this exchange at this address. */
export function checkVenue(name: string, url: string): Venue {
  const forbidden = forbiddenIn(name) ?? forbiddenIn(url)
  if (forbidden !== null)
    throw new ForbiddenSourceError(
      `Prices from ${forbidden} must never be recorded. Remove it from the recorder's setup.`
    )
  return checkVenueName(name)
}

/** Throws unless a price that says it comes from this exchange may be written or read. */
export function checkVenueName(name: string): Venue {
  const forbidden = forbiddenIn(name)
  if (forbidden !== null)
    throw new ForbiddenSourceError(
      `Prices from ${forbidden} must never be recorded or read. Delete what holds them.`
    )
  if (!isVenue(name))
    throw new ForbiddenSourceError(
      `${name} is not an exchange this project may use. Only ${VENUES.join(" and ")} are allowed.`
    )
  return name
}
