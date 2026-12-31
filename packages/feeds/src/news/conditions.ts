/**
 * What is going on right now: outages and congestion. Each reader lists only what
 * has not ended yet, so an empty list is good news.
 */
import { newYork, newYorkDay, type Impact, type NewsItem } from "@ktrader/core"

import { SourceError } from "../http"
import { get, list, num, parseJson, text, time, webAddress } from "../json"
import { withoutBitcoinCash, words } from "./words"

/*
 * Exchanges report every coin whose deposits are late, several a week. Only what can
 * touch Bitcoin's price or orders counts.
 */
const TRADING = words(
  "trading | trade | market data | order* | matching | websocket* | bitcoin | btc"
)
/** Faults that can include trading, unless they name another service. */
const GENERAL = words("platform | api | fix | connectivity | outage")
const OTHER_SERVICE = words(
  "card* | payment* | staking | deposits | withdrawals"
)
const OTHER_MARKET = words(
  `perp* | derivative* | futures | option* | equities | xstocks | prediction* |
   prop`
)
/** Next to one of these, the other markets and services are only a part of it. */
const EVERYTHING = words("spot | all | full")
/** Status pages carry announcements too. */
const ANNOUNCEMENT = words("deprecat* | deployment* | notification*")
/** Nobody's bitcoin gets in or out, so this exchange's price can drift away from the others. */
const ALL_FUNDS = words(
  `all withdrawals | all deposits | all crypto | all assets | all networks |
   crypto withdrawal* | crypto deposit* | cryptocurrency withdrawal* |
   cryptocurrency deposit*`
)

function impactOf(incident: string): Impact | null {
  const isOnlyAbout = (other: RegExp) =>
    other.test(incident) && !EVERYTHING.test(incident)
  if (ANNOUNCEMENT.test(incident) || isOnlyAbout(OTHER_MARKET)) return null
  if (TRADING.test(incident)) return 2
  if (GENERAL.test(incident) && !isOnlyAbout(OTHER_SERVICE)) return 2
  return ALL_FUNDS.test(incident) ? 1 : null
}

/** A status page in the format most of them share, https://www.atlassian.com/software/statuspage */
export function readIncidents(
  exchange: string,
  body: string,
  now: number
): NewsItem[] {
  const page = parseJson(body)
  const incidents = get(page, "incidents")
  if (!Array.isArray(incidents))
    throw new SourceError("The answer has no list of incidents.")
  return incidents.flatMap((incident): NewsItem[] => {
    const id = text(get(incident, "id"))
    const name = text(get(incident, "name"))
    const url =
      webAddress(get(incident, "shortlink")) ??
      webAddress(get(get(page, "page"), "url"))
    if (id === null || name === null || url === null) return []
    const impact = impactOf(withoutBitcoinCash(name))
    if (impact === null) return []
    return [
      {
        id,
        ts: time(get(incident, "created_at")) ?? now,
        seenTs: now,
        source: `${exchange} status`,
        title: `${exchange}: ${name}`,
        url,
        impact,
        topics: ["exchange"],
      },
    ]
  })
}

/** https://docs.kalshi.com/api-reference/exchange/get-exchange-status */
export function readKalshiStatus(body: string, now: number): NewsItem[] {
  const exchange = parseJson(body)
  // Kalshi runs in parts that can pause on their own. The top level describes only the first of them.
  const part =
    list(get(exchange, "exchange_index_statuses")).find((one) =>
      /crypto/i.test(text(get(one, "description")) ?? "")
    ) ?? exchange
  const isTrading = get(part, "trading_active")
  if (typeof isTrading !== "boolean")
    throw new SourceError("The answer does not say whether trading is open.")
  if (isTrading && get(part, "exchange_active") !== false) return []
  const resumes = time(get(exchange, "exchange_estimated_resume_time"))
  return [
    {
      id: `paused-${newYorkDay(now)}`,
      ts: now,
      seenTs: now,
      source: "Kalshi",
      title:
        resumes === null
          ? "Kalshi has paused trading"
          : `Kalshi has paused trading until about ${clock(resumes)} New York time`,
      url: "https://kalshi.com",
      impact: 3,
      topics: ["exchange"],
    },
  ]
}

/** In satoshis per virtual byte. A quiet network costs 1 to 5. */
const HIGH_FEE = 100

/** https://mempool.space/docs/api/rest#get-recommended-fees */
export function readNetworkFees(body: string, now: number): NewsItem[] {
  const fee = num(get(parseJson(body), "fastestFee"))
  if (fee === null) throw new SourceError("The answer has no fees.")
  if (fee < HIGH_FEE) return []
  return [
    {
      id: `fees-${newYorkDay(now)}`,
      ts: now,
      seenTs: now,
      source: "mempool.space",
      title: `The Bitcoin network is congested: ${Math.round(fee)} sat/vB to get into the next block`,
      url: "https://mempool.space",
      impact: 1,
      topics: ["network"],
    },
  ]
}

function clock(ts: number): string {
  const { hour, minute } = newYork(ts)
  return [hour, minute].map((part) => String(part).padStart(2, "0")).join(":")
}
