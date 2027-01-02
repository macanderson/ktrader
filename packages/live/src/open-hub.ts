/**
 * Puts a hub together for a server: Kalshi's clients, the request budget and the
 * key, if there is one. For the web app, the scheduled jobs and the bot.
 */
import { validateHeaderValue } from "node:http"
import type { Agent } from "node:http"

import { createBudget } from "@ktrader/kalshi/budget"
import type { TokenBudget } from "@ktrader/kalshi/budget"
import type { ClockMeasure } from "@ktrader/kalshi/connection"
import { BITCOIN_15M, seriesWith } from "@ktrader/kalshi/coins"
import { LIVE_HOSTS } from "@ktrader/kalshi/hosts"
import type { KalshiHosts } from "@ktrader/kalshi/hosts"
import { KalshiRest } from "@ktrader/kalshi/rest"
import {
  authHeaders,
  CredentialError,
  credentialsFrom,
} from "@ktrader/kalshi/sign"
import type { KalshiCredentials } from "@ktrader/kalshi/sign"
import type { SocketOptions } from "@ktrader/kalshi/socket"

import { systemClock } from "./clock"
import type { Feed, OpenFeed } from "./feed"
import { createHub } from "./hub"
import type { Hub, HubOptions } from "./hub"
import { kalshiFeed } from "./kalshi-feed"

/**
 * Kalshi gives an address 200 tokens a second, but a server can share its address
 * with strangers. The capacity is what a start costs: the contracts and five
 * pages of trades.
 */
const BUDGET = { capacity: 300, perSecond: 50 }

/**
 * The allowance of requests for the hubs of one process. Give every hub the
 * same one, so that together they ask no more than one address may.
 *
 * @param threads How many threads of the process have hubs. Each has an allowance of its
 * own, and together they go no faster than one. Only the start costs each its full price.
 */
export const hubBudget = (
  now: () => number = Date.now,
  threads = 1
): TokenBudget =>
  createBudget({ ...BUDGET, perSecond: BUDGET.perSecond / threads, now })

export interface ReadKey {
  /** Null reads Kalshi's public endpoints every few seconds. */
  credentials: KalshiCredentials | null
  /** Why there is no key, as one sentence for the page. */
  whyPolling?: string
}

/** A key as it was saved. A half that is missing is empty. */
export interface SavedKey {
  keyId: string
  privateKey: string
}

/** A key can look right and still be too short to sign, or have a character in its ID that no request may carry. */
function tryOut(credentials: KalshiCredentials): void {
  try {
    const headers = authHeaders(credentials, "GET", "/")
    for (const [name, value] of Object.entries(headers))
      validateHeaderValue(name, value)
  } catch {
    throw new CredentialError(
      "The API key cannot be used. Copy its ID and the private key again."
    )
  }
}

/** Makes a saved key usable, or says why prices have to do without one. The sentence never holds a part of it. */
export function parseKey(saved: SavedKey | null): ReadKey {
  try {
    const credentials = credentialsFrom(saved?.keyId, saved?.privateKey)
    if (credentials) tryOut(credentials)
    return credentials
      ? { credentials }
      : {
          credentials,
          whyPolling:
            "There is no API key, so prices are read every few seconds.",
        }
  } catch (error) {
    if (!(error instanceof CredentialError)) throw error
    const whyPolling = `${error.message} Until that is fixed, prices are read every few seconds.`
    return { credentials: null, whyPolling }
  }
}

export interface OpenHubOptions
  extends
    ReadKey,
    Pick<HubOptions, "watchExchanges" | "clock" | "pollEvery" | "of"> {
  /** The real exchange unless told otherwise. */
  hosts?: KalshiHosts
  /** The allowance of requests: `hubBudget`. One of its own unless given. */
  budget?: TokenBudget
  /** For a `clock` that goes by Kalshi's time: how the connection corrects it, and the reads over REST bear witness. See `ClockMeasure`. */
  measure?: ClockMeasure
  /** Hears every change that Kalshi's live feed brings, for the variables. See `SocketOptions.onMarketEvent`. */
  onMarketEvent?: SocketOptions["onMarketEvent"]
  /** See `SocketOptions.factsFeed`. */
  factsFeed?: SocketOptions["factsFeed"]
  /** Both are for networks that need a proxy. */
  agent?: Agent
  fetch?: typeof globalThis.fetch
}

export function openHub(options: OpenHubOptions): Hub {
  const {
    credentials,
    hosts = LIVE_HOSTS,
    agent,
    fetch,
    budget,
    measure,
    onMarketEvent,
    factsFeed,
    ...rest
  } = options
  const { clock = systemClock, of = BITCOIN_15M } = options
  const now = (): number => clock.now()
  let feed: Feed | null = null

  const client = new KalshiRest({
    hosts,
    fetch,
    now,
    measure,
    budget: budget ?? hubBudget(now),
    // Whatever fails is asked again soon anyway.
    tries: 2,
    timeoutMs: 5_000,
    // A signed request counts against the account and not against a shared address.
    // But Kalshi turns down everything a wrong key has signed, so it has to prove itself first.
    sign: (method, path, ts) =>
      credentials && feed?.status().isLive
        ? authHeaders(credentials, method, path, ts)
        : {},
  })
  const live = {
    credentials,
    rest: client,
    url: hosts.socket,
    agent,
    now,
    measure,
    onMarketEvent,
    factsFeed,
    // The coin's own index, and the news of this series and nothing else. Kalshi's index
    // channel has none of an underlying that it does not price itself (`PACKAGE_SERIES`).
    index: of.coin.source === "cfbenchmarks" ? of.coin.index : null,
    series: seriesWith(of),
  }
  const openFeed: OpenFeed | null = credentials
    ? (sink) => (feed = kalshiFeed({ ...live, credentials })(sink))
    : null
  return createHub({ ...rest, rest: client, openFeed })
}
