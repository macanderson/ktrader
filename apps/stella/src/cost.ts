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
 *
 * Of one that broke off, sometimes nothing is known, not even its tokens. It counts as much as the dearest
 * answer of its session so far, and never less than what there was to read: the conversation, which a turn that goes
 * on reads again, and what it was asked.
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

/** As many letters as one token has at least, so that a text never counts too few. */
const LETTERS_IN_TOKEN = 3

/** For one turn. What it returns gives null for an event that is about no answer. */
export function openCosts({
  model,
  prompt,
  heardLetters,
  dearestUsd: before,
}: {
  model: string
  prompt: string | null
  /** How long the conversation is that goes on. 0 for a new one. */
  heardLetters: number
  /** The most that one answer of the session counted before this turn. */
  dearestUsd: number
}): (event: UsageEvent) => Cost | null {
  let dearestUsd = Math.max(
    before,
    assumedCost(model, {
      read: Math.ceil(
        (heardLetters + (prompt?.length ?? 0)) / LETTERS_IN_TOKEN
      ),
      cached: 0,
      intoCache: 0,
      written: 0,
    })
  )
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
