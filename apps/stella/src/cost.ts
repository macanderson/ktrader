/**
 * What each answer of a turn counts in dollars, and whether anybody said so. An answer without a
 * cost counts at the cautious price of `packages/agent/src/purse.ts`, never as free.
 *
 * Stella always writes `cost_usd`. So a cost that nobody knows does not look like a missing one:
 *
 *   step_usage, cost_usd 0 with tokens    Stella has no price for the model. A model that is
 *                                         really free looks the same, and counts too much here
 *   step_usage, complete false            the provider never said what was used: an estimate
 *   usage_incomplete                      the answer broke off after it was asked for
 */
import { assumedCost, type TokensUsed } from "@ktrader/agent/claude"

/** Stella's `CompletionUsage`: `cached_input_tokens` is a part of `input_tokens`, `cache_write_tokens` is not. */
interface Usage {
  input_tokens?: number
  output_tokens?: number
  cached_input_tokens?: number
  cache_write_tokens?: number
}

export interface UsageEvent extends Usage {
  type?: string
  model?: string
  cost_usd?: number
  /** Stella's own count of what it sent, before the answer. */
  estimated_input_tokens?: number
  complete?: boolean
  /** Of an answer that broke off: what was known by then. */
  partial?: { usage: Usage; cost_usd: number }
}

export interface Cost {
  usd: number
  /** False for one that is assumed. */
  isReported: boolean
}

/** For one turn. Null for an event that is about no answer. */
export function openCosts(): (event: UsageEvent) => Cost | null {
  let dearestUsd = 0
  return (event) => {
    const isBroken = event.type === "usage_incomplete"
    if (!isBroken && event.type !== "step_usage") return null
    const said = (isBroken ? event.partial?.cost_usd : event.cost_usd) ?? 0
    const used = usedBy(isBroken ? (event.partial?.usage ?? {}) : event)
    const isEmpty = Object.values(used).every((tokens) => tokens === 0)
    const isReported =
      !isBroken &&
      event.cost_usd !== undefined &&
      event.complete !== false &&
      (said > 0 || isEmpty)
    let usd = said
    if (!isReported) {
      // Nothing is known of it at all: as much as the dearest answer of this turn so far.
      const assumed = isEmpty
        ? dearestUsd
        : assumedCost(event.model ?? "", used)
      usd = Math.max(said, assumed)
    }
    dearestUsd = Math.max(dearestUsd, usd)
    return { usd, isReported }
  }
}

function usedBy({
  input_tokens: input = 0,
  output_tokens: written = 0,
  cached_input_tokens: cached = 0,
  cache_write_tokens: intoCache = 0,
  estimated_input_tokens: estimated = 0,
  complete,
}: UsageEvent): TokensUsed {
  // The estimate only stands in: it is not what a provider bills.
  const all = complete === false ? Math.max(input, estimated) : input
  return { read: Math.max(0, all - cached), cached, intoCache, written }
}
