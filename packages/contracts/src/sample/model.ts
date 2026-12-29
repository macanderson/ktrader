/**
 * The sample's odds: Bitcoin as a random walk with a fixed volatility.
 *
 * This is the first formula in any textbook. It leaves out nearly everything that
 * matters, such as how much the price moves today and that a contract settles on the
 * average of a minute. The numbers around it, such as fees and edges, are the real ones.
 */
import type {
  ContractView,
  IndexTick,
  LiveEvent,
  MarketSpec,
  MarketView,
  Quote,
} from "@ktrader/core"
import { confirmedTs, impliedOdds, quoteAge } from "@ktrader/core"
import { score } from "@ktrader/core/decide"
import type { ScoreInputs } from "@ktrader/core/decide"
import { isQuiet } from "@ktrader/core/live/calendar"
import type {
  ModelInputs,
  SignalModel,
} from "@ktrader/core/platform/contract-type"
import { signalId } from "@ktrader/core/platform/signal"
import type { Signal } from "@ktrader/core/platform/signal"
import type { StrategyPackage } from "@ktrader/core/platform/strategy"
import { planOf } from "@ktrader/core/plan"
import { fairValue } from "@ktrader/core/pricing/fair-value"
import { edgeAt } from "@ktrader/core/rules/signal"
import { bestOffer, onYesScale } from "@ktrader/core/rules/side"
import { NEW_RULE_STATE, stepRule } from "@ktrader/core/sim/rule-engine"

import { SAMPLE_ID, SAMPLE_MODEL } from "./names"

const SECOND = 1_000
const YEAR = 365 * 24 * 3_600 * SECOND
/** A normal day for Bitcoin. */
const YEARLY_VOLATILITY = 0.45
/** An older price says nothing about now. */
const MAX_AGE = 5 * SECOND
const SIGNAL_LIFE = 5 * SECOND

/** Throws when it cannot run one of the strategies. */
export function createSampleModel(
  inputs: ModelInputs,
  strategies: readonly StrategyPackage[]
): SignalModel {
  for (const { rule, modelVersion } of strategies) {
    if (rule.market !== "updown")
      throw new Error("Its rule is not for 15-minute contracts.")
    if (modelVersion !== SAMPLE_MODEL)
      throw new Error(`Its rule was made for the model ${modelVersion}.`)
  }

  let { events } = inputs
  let specs = new Map<string, MarketSpec>()
  const quotes = new Map<string, Quote>()
  let index: IndexTick | null = null
  /** One signal per strategy and contract: `strategy id:version:ticker`. */
  const sent = new Set<string>()

  function push(event: LiveEvent): void {
    if (event.type === "hello") {
      specs = new Map()
      quotes.clear()
      index = null
    } else if (event.type === "markets") {
      specs = new Map(
        event.markets
          .filter(({ kind }) => kind === "updown")
          .map((spec) => [spec.ticker, spec])
      )
      for (const ticker of quotes.keys())
        if (!specs.has(ticker)) quotes.delete(ticker)
      for (const key of sent)
        if (!specs.has(key.slice(key.lastIndexOf(":") + 1))) sent.delete(key)
    } else if (event.type === "quotes") {
      for (const quote of event.quotes)
        if (specs.has(quote.ticker)) quotes.set(quote.ticker, quote)
    } else if (event.type === "index") index = event.tick
  }

  /** Null when it is too old, and when it is from after `now`: nothing may look ahead. */
  function current<T extends { ts: number; provenTs?: number }>(
    value: T | null | undefined,
    now: number
  ): T | null {
    if (!value) return null
    const age = now - confirmedTs(value)
    return age >= 0 && age <= MAX_AGE ? value : null
  }

  function viewOf(spec: MarketSpec, now: number): ContractView {
    const quote = current(quotes.get(spec.ticker), now)
    const tick = current(index, now)
    const left = Math.max(spec.closeTs - now, 0)
    const fair =
      tick &&
      fairValue(spec, {
        ts: tick.ts,
        ...(tick.provenTs !== undefined && { provenTs: tick.provenTs }),
        closeTs: spec.closeTs,
        mean: tick.value,
        sd: tick.value * YEARLY_VOLATILITY * Math.sqrt(left / YEAR),
      })
    const known: ScoreInputs = {
      now,
      spec,
      quote,
      fair,
      // The sample has proven nothing, so only Kalshi's price counts for a verdict.
      blended: quote && impliedOdds(quote),
      modelWeight: 0,
      oddsError: null,
      newsWindow: isQuiet(events, now),
      bankroll: 0,
      atRisk: 0,
    }
    return { spec, quote, fair, score: score(known), plan: planOf(known) }
  }

  function signalOf(
    strategy: StrategyPackage,
    { spec, quote, fair, score: { blended } }: ContractView,
    now: number
  ): Signal | null {
    const { id, version, rule, checksum } = strategy
    const key = `${id}:${version}:${spec.ticker}`
    if (!quote || !fair || sent.has(key)) return null
    const view: MarketView = {
      ts: now,
      spec,
      bid: quote.bid,
      ask: quote.ask,
      bidQty: quote.bidQty,
      askQty: quote.askQty,
      quoteAgeMs: quoteAge(quote, now),
      model: fair.yes,
      blended,
      lastWindowSd: null,
      newsWindow: isQuiet(events, now),
      // The sample keeps no history. A rule that looks back finds nothing and stays out.
      past: {
        mid: () => null,
        index: (secondsAgo) =>
          secondsAgo === 0 ? (index?.value ?? null) : null,
        bigNet: () => null,
      },
      // A signal is the same for everybody, so nobody's position goes into it.
      position: { ticker: spec.ticker, qty: 0, cost: 0, realized: 0, fees: 0 },
      orders: [],
    }
    const [intent] = stepRule(rule, NEW_RULE_STATE, view).intents
    if (intent?.kind !== "place") return null
    const side = intent.request.book === "bid" ? "yes" : "no"
    const price = bestOffer(side, quote)
    const edge = edgeAt(rule, side, price, view, "model")
    if (price === null || edge === null) return null
    sent.add(key)
    return {
      id: signalId({ strategyId: id, ticker: spec.ticker, ts: now }),
      contractTypeId: SAMPLE_ID,
      strategyId: id,
      strategyVersion: version,
      ticker: spec.ticker,
      eventTicker: spec.eventTicker,
      ts: now,
      expiresTs: Math.min(now + SIGNAL_LIFE, spec.closeTs),
      side,
      odds: side === "yes" ? fair.yes : 1 - fair.yes,
      price,
      maxPrice: onYesScale(side, intent.request.price),
      edge,
      capacity: side === "yes" ? quote.askQty : quote.bidQty,
      modelVersion: SAMPLE_MODEL,
      strategyChecksum: checksum,
    }
  }

  return {
    push,
    update(change) {
      events = change.events ?? events
    },
    read(now) {
      const contracts = [...specs.values()]
        .filter(({ closeTs }) => closeTs > now)
        .sort((a, b) => a.closeTs - b.closeTs)
        .map((spec) => viewOf(spec, now))
      const signals = contracts.flatMap((view) =>
        strategies.flatMap((strategy) => signalOf(strategy, view, now) ?? [])
      )
      return {
        board: { contractTypeId: SAMPLE_ID, ts: now, contracts, detail: null },
        signals,
      }
    },
  }
}
