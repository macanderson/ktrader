/**
 * Saved days for the tests of the scores job: made-up contracts on which any way to buy
 * makes something, a strategy that buys all of them, and a clock that a test moves.
 */
import type { KnownEvent, MarketBars } from "@ktrader/core"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { publishDataset, saveShard } from "@ktrader/db"

import type { Clock } from "../../clock"
import { systemClock } from "../../clock"
import { windowAt } from "../../testing/fake-past"
import type { ScoredDataset, ScoredStrategy } from "../score-strategies"

export const SECOND = 1_000
export const MINUTE = 60 * SECOND
export const DAY = 24 * 60 * MINUTE
export const WINDOW = 15 * MINUTE
/** A Sunday at midnight UTC. */
export const BEGIN = Date.UTC(2026, 10, 1)
export const NOW = BEGIN + 60 * DAY
export const OWNER: Viewer = { userId: "owner", role: "owner" }
export const BTC: ScoredDataset = { id: "btc-15m", series: "KXBTC15M" }
export const ETH: ScoredDataset = { id: "eth-15m", series: "KXETH15M" }
export const HOURLY: ScoredDataset = { id: "btc-hourly", series: "KXBTCD" }

/** Up costs 50 cents all the time and wins seven times out of ten: any way to buy it makes something. */
export const ALWAYS: ScoredStrategy = {
  id: "always",
  hash: "always-hash",
  rule: { ...ruleOf("learned-odds"), entry: { kind: "always", side: "yes" } },
}

function ruleOf(part: string): ScoredStrategy["rule"] {
  const found = STRATEGY_VERSIONS.find(({ id }) => id.startsWith(part))
  if (!found) throw new Error(`The catalog has no ${part}.`)
  return found.rule
}

export const versionWhere = (
  test: (version: (typeof STRATEGY_VERSIONS)[number]) => boolean
): ScoredStrategy => {
  const found = STRATEGY_VERSIONS.find(test)
  if (!found) throw new Error("The catalog has no such version.")
  return found
}
export const NIGHTLY = versionWhere(
  ({ rule }) => "numbers" in rule.entry && rule.entry.numbers === "nightly"
)

export function clockAt(start: number): Clock & { pass(ms: number): void } {
  let now = start
  return { ...systemClock, now: () => now, pass: (ms) => void (now += ms) }
}

/** News that kept a careful bot out for the first `hours` of one UTC day, and was known long before. */
export const newsOn = (day: number, hours: number): KnownEvent => ({
  id: `news-${day}`,
  quietFrom: BEGIN + day * DAY,
  quietTo: BEGIN + day * DAY + hours * 60 * MINUTE,
  knownFrom: BEGIN - DAY,
})
/** `ALWAYS`, which stays out around scheduled news, without that. */
export const BOLD: ScoredStrategy = {
  id: "bold",
  hash: "bold-hash",
  rule: {
    ...ALWAYS.rule,
    filters: { ...ALWAYS.rule.filters, skipNews: false },
  },
}

/** The windows of one UTC day. With `nightly`, the nightly numbers gave odds too. */
export const dayOfMarkets = (day: number, nightly?: number): MarketBars[] =>
  Array.from({ length: DAY / WINDOW }, (_, i) =>
    // Our odds say up a little more often than its price does: the account grows slowly.
    windowAt(BEGIN + day * DAY + (i + 1) * WINDOW, 0.52, nightly)
  )
export const usual = (days: number): MarketBars[][] =>
  Array.from({ length: days }, (_, day) => dayOfMarkets(day))

export async function publish(
  store: DocumentStore,
  dataset: ScoredDataset,
  days: MarketBars[][],
  /** The scheduled news of each day, by its place in `days`. A day without a list does not know its own. */
  events: Record<number, KnownEvent[]> = {}
): Promise<void> {
  const shards = []
  for (const [day, markets] of days.entries()) {
    const shard = await saveShard(store, dataset.id, markets)
    shards.push(day in events ? { ...shard, events: events[day] } : shard)
  }
  await publishDataset(
    store,
    {
      id: dataset.id,
      title: dataset.id,
      kind: dataset.series === "KXBTCD" ? "above" : "updown",
      stepMs: MINUTE,
      // The newest day is locked: the nightly tests take it too.
      lockedFrom: BEGIN + (days.length - 1) * DAY,
      source: "Made up for a test.",
    },
    shards
  )
}

/** A store that writes down the order in which the documents of scores are written. */
export function watched(
  store: DocumentStore,
  onWrite: (name: string) => void = () => undefined
): DocumentStore {
  return {
    ...store,
    compareAndSwap(name, body, etag) {
      if (name.startsWith("strategies/")) onWrite(name)
      return store.compareAndSwap(name, body, etag)
    },
  }
}
