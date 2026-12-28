/**
 * Where news comes from: official offices, a news search, and pages that say
 * whether an exchange or the network is in trouble. None of them needs a key.
 */
import {
  fromNewYork,
  newYork,
  type Impact,
  type NewsItem,
  type NewsTopic,
} from "@ktrader/core"

import type { EventKind } from "../calendar/event"
import { readIncidents, readKalshiStatus, readNetworkFees } from "./conditions"
import { parseFeed, type FeedEntry } from "./feed"
import { rate, type Rating } from "./rules"

export interface NewsSource {
  id: string
  label: string
  url: string
  everyMs: number
  /** The scheduled events whose results appear here first. It is asked more often right after one. */
  publishes?: readonly EventKind[]
  /** One million unless given. */
  maxBytes?: number
  /** It lists only what is going on right now, so whatever it no longer lists is over. */
  ongoing?: true
  /**
   * Turns an answer into news. Ids only have to be unique within the source.
   * Throws a SourceError when the answer is not what this source normally sends.
   */
  read: (body: string, now: number) => NewsItem[]
}

const MINUTE = 60_000

type Office = Omit<NewsSource, "maxBytes" | "ongoing" | "read">

/** An office that announces its own decisions. Its name counts as part of every headline. */
function office(name: string, source: Office): NewsSource {
  return {
    ...source,
    // The White House repeats the full text of every document.
    maxBytes: 2_000_000,
    read: (body, now) =>
      parseFeed(body).flatMap((entry) => {
        const rating = rate(`${name}: ${entry.title}`, "official")
        return rating ? [toNews(entry, name, rating, now)] : []
      }),
  }
}

/**
 * One monthly report of the Bureau of Labor Statistics. The calendar says when it is
 * due, so an hourly look is enough the rest of the time.
 */
function monthlyReport(
  feed: string,
  label: string,
  kind: EventKind,
  topic: NewsTopic,
  impact: Impact
): NewsSource {
  return {
    id: `bls-${feed}`,
    label,
    url: `https://www.bls.gov/feed/${feed}.rss`,
    everyMs: 60 * MINUTE,
    publishes: [kind],
    read: (body, now) =>
      parseFeed(body).map((entry) => {
        // Entries are stamped while they are being prepared, up to 40 minutes before the release.
        const { year, month, day } = newYork(entry.ts ?? now)
        const ts = fromNewYork(year, month, day, 8, 30)
        return toNews(
          { ...entry, ts },
          "Bureau of Labor Statistics",
          { impact, topics: [topic] },
          now
        )
      }),
  }
}

/**
 * A search over a few trusted publishers: without them it returns mostly advertising.
 * Google allows this feed in one person's own reader, and refused us when we asked
 * every two minutes.
 */
function googleNews(
  id: string,
  label: string,
  minutes: number,
  search: string
): NewsSource {
  const query = new URLSearchParams({
    q: search,
    hl: "en-US",
    gl: "US",
    ceid: "US:en",
  })
  return {
    id,
    label,
    url: `https://news.google.com/rss/search?${query}`,
    everyMs: minutes * MINUTE,
    read: (body, now) =>
      parseFeed(body).flatMap((entry) => {
        const publisher = entry.publisher ?? "Google News"
        const suffix = ` - ${publisher}`
        const title = entry.title.endsWith(suffix)
          ? entry.title.slice(0, -suffix.length)
          : entry.title
        const rating = rate(title, "press")
        return rating
          ? [toNews({ ...entry, title }, publisher, rating, now)]
          : []
      }),
  }
}

const NEWSROOMS =
  "site:apnews.com OR site:bloomberg.com OR site:cnbc.com OR site:ft.com OR site:reuters.com OR site:wsj.com"
const CRYPTO_NEWSROOMS =
  "site:coindesk.com OR site:cointelegraph.com OR site:theblock.co"

function statusPage(exchange: string, url: string): NewsSource {
  return {
    id: `${exchange.toLowerCase()}-status`,
    label: `${exchange} status page`,
    url,
    everyMs: MINUTE,
    ongoing: true,
    read: (body, now) => readIncidents(exchange, body, now),
  }
}

function toNews(
  { id, ts, title, url }: FeedEntry,
  source: string,
  rating: Rating,
  now: number
): NewsItem {
  // A date in the future is a scheduling quirk, not news from tomorrow.
  const published = Math.min(ts ?? now, now)
  return { id, ts: published, seenTs: now, source, title, url, ...rating }
}

export const NEWS_SOURCES: readonly NewsSource[] = [
  office("Federal Reserve", {
    id: "fed",
    label: "Federal Reserve",
    url: "https://www.federalreserve.gov/feeds/press_all.xml",
    everyMs: 5 * MINUTE,
    publishes: ["fed-decision", "fed-minutes"],
  }),
  monthlyReport("cpi", "BLS: consumer prices", "cpi", "inflation", 3),
  monthlyReport("empsit", "BLS: jobs report", "jobs", "jobs", 3),
  monthlyReport("ppi", "BLS: producer prices", "ppi", "inflation", 2),
  office("Bureau of Economic Analysis", {
    id: "bea",
    label: "BEA: growth and spending",
    url: "https://apps.bea.gov/rss/rss.xml",
    everyMs: 10 * MINUTE,
    publishes: ["pce", "gdp"],
  }),
  office("SEC", {
    id: "sec-press",
    label: "SEC press releases",
    url: "https://www.sec.gov/news/pressreleases.rss",
    everyMs: 5 * MINUTE,
  }),
  // The approval of the first Bitcoin funds came as a statement, not as a press release.
  office("SEC", {
    id: "sec-statements",
    label: "SEC statements",
    url: "https://www.sec.gov/news/statements.rss",
    everyMs: 5 * MINUTE,
  }),
  office("CFTC", {
    id: "cftc",
    label: "CFTC press releases",
    url: "https://www.cftc.gov/RSS/RSSGP/rssgp.xml",
    everyMs: 30 * MINUTE,
  }),
  office("White House", {
    id: "white-house",
    label: "White House",
    url: "https://www.whitehouse.gov/news/feed/",
    everyMs: 10 * MINUTE,
  }),

  // The two searches are written differently because each only stays on its subject this way.
  googleNews(
    "google-bitcoin",
    "Google News: Bitcoin",
    5,
    `bitcoin when:1d ${NEWSROOMS} OR ${CRYPTO_NEWSROOMS}`
  ),
  googleNews(
    "google-world",
    "Google News: world",
    10,
    `when:1h ("federal reserve" OR kalshi OR tariffs OR ceasefire OR "air strikes" OR "government shutdown") (${NEWSROOMS})`
  ),

  // The exchanges behind the index that settles these contracts.
  statusPage(
    "Kraken",
    "https://status.kraken.com/api/v2/incidents/unresolved.json"
  ),
  statusPage(
    "Bitstamp",
    "https://status.bitstamp.net/api/v2/incidents/unresolved.json"
  ),
  statusPage(
    "Coinbase",
    "https://status.coinbase.com/api/v2/incidents/unresolved.json"
  ),
  statusPage(
    "Gemini",
    "https://status.gemini.com/api/v2/incidents/unresolved.json"
  ),
  statusPage(
    "Crypto.com",
    "https://status.crypto.com/api/v2/incidents/unresolved.json"
  ),
  statusPage("Bullish", "https://status.bullish.com/api/v2/summary.json"),

  {
    id: "kalshi-status",
    label: "Kalshi exchange status",
    url: "https://external-api-read.kalshi.com/trade-api/v2/exchange/status",
    everyMs: MINUTE,
    ongoing: true,
    read: readKalshiStatus,
  },
  {
    id: "network-fees",
    label: "Bitcoin network fees",
    url: "https://mempool.space/api/v1/fees/recommended",
    everyMs: 10 * MINUTE,
    ongoing: true,
    read: readNetworkFees,
  },
]
