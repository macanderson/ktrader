/**
 * Links to contracts on Kalshi's website. Safe in the browser.
 *
 * Kalshi's API has no field for them, so they are built from tickers. We only
 * ever hand them to a person to click: nothing here requests kalshi.com.
 */
import { UPDOWN_SERIES } from "./coins"

const SITE = "https://kalshi.com"

/** Kalshi's own rule: the series title in lower case, without punctuation, joined by hyphens. */
export const slugify = (title: string): string =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/[\s-]+/g, "-")

/** What Kalshi puts in the path for the series we follow: made from the title it gives each of them. */
const SLUGS: Record<string, string> = {
  ...Object.fromEntries(
    UPDOWN_SERIES.map(({ series, title }) => [series, slugify(title)])
  ),
  KXBTCD: "bitcoin-price-abovebelow",
  KXBTC: "bitcoin-range",
}

/** A `MarketSpec` fits. With only a ticker, the rest is read off it. */
export interface LinkTarget {
  ticker: string
  eventTicker?: string
  seriesTicker?: string
}

const segment = (text: string): string => encodeURIComponent(text.toLowerCase())

const beforeDash = (ticker: string, dash: number): string =>
  dash < 0 ? ticker : ticker.slice(0, dash)

/**
 * Opens the event with this exact contract already picked in the order ticket.
 *
 * Pass the series title from the API when there is one: Kalshi builds its
 * address from it, has renamed one of these series before, and a wrong address
 * can lose the contract on the way. For a series whose title we do not know, the
 * link goes through Kalshi's own lookup by ticker instead.
 */
export function contractUrl(target: LinkTarget, seriesTitle?: string): string {
  const { ticker } = target
  const page = eventUrl(target, seriesTitle)
  return page === null
    ? `${SITE}/markets_by_ticker/${segment(ticker)}`
    : `${page}?${new URLSearchParams({ op_market_ticker: ticker }).toString()}`
}

/** The event page alone, with nothing picked: the fallback if the contract link misbehaves. Null when the series title is unknown. */
export function eventUrl(
  target: LinkTarget,
  seriesTitle?: string
): string | null {
  const { ticker } = target
  const event =
    target.eventTicker ?? beforeDash(ticker, ticker.lastIndexOf("-"))
  const series = target.seriesTicker ?? beforeDash(ticker, ticker.indexOf("-"))
  const slug = seriesTitle ? slugify(seriesTitle) : SLUGS[series]
  return slug
    ? `${SITE}/markets/${segment(series)}/${slug}/${segment(event)}`
    : null
}

/** The series page. Kalshi forwards it to whichever event it features, so this always lands somewhere sensible. */
export const seriesUrl = (seriesTicker: string): string =>
  `${SITE}/markets/${segment(seriesTicker)}`
