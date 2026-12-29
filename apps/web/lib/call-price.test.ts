import type { Quote } from "@ktrader/core"
import { score, THRESHOLDS } from "@ktrader/core/decide"
import type { ScoreInputs } from "@ktrader/core/decide"
import { market, OPEN } from "@ktrader/core/flow/testing"
import { planOf } from "@ktrader/core/plan"
import { CONTRACT, DOLLAR } from "@ktrader/core/units"
import { CallCard, PRICE_STANDS_MS } from "@ktrader/ui/kit/call-card"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const spec = market()

const quoteAt = (ts: number, over: Partial<Quote> = {}): Quote => ({
  ticker: spec.ticker,
  ts,
  bid: 5_300,
  bidQty: 400 * CONTRACT,
  ask: 5_500,
  askQty: 400 * CONTRACT,
  last: 5_400,
  ...over,
})

const inputsAt = (now: number, quote: Quote): ScoreInputs => ({
  now,
  spec,
  quote,
  fair: { ticker: spec.ticker, ts: now, yes: 0.63, expected: 0, sd: 1, z: 0 },
  blended: 0.6,
  modelWeight: 0.5,
  oddsError: 0.01,
  newsWindow: false,
  bankroll: 1_000 * DOLLAR,
  atRisk: 0,
})

/** The card as the Now page draws it, from what the engine itself decided. */
function buttonsFor(inputs: ScoreInputs): { reason: string; text: string } {
  const made = score(inputs)
  const markup = renderToStaticMarkup(
    createElement(CallCard, {
      market: spec,
      quote: inputs.quote,
      score: made,
      plan: planOf(inputs),
      now: inputs.now,
      href: "https://kalshi.com/markets/sample",
    })
  )
  return {
    reason: made.verdict.kind === "wait" ? made.verdict.reason : "trade",
    text: [...markup.matchAll(/<a [^>]+>(.*?)<\/a>/g)]
      .map(([, inside = ""]) => inside.replace(/<[^>]+>/g, " "))
      .join(" ")
      .replace(/\s+/g, " "),
  }
}

describe("the price on a trade button", () => {
  it("lasts as long as the engine's own limit for a quote", () => {
    expect(PRICE_STANDS_MS).toBe(THRESHOLDS.maxQuoteAgeMs)
  })

  /** The moments at which the engine gives its reason before it has looked at the age of the quote. */
  const MOMENTS = [
    { reason: "just_opened", now: OPEN + 30 * SECOND, over: {} },
    { reason: "closing", now: OPEN + 15 * MINUTE - 10 * SECOND, over: {} },
    // Less than one contract on offer is no offer.
    { reason: "no_quote", now: OPEN + 8 * MINUTE, over: { askQty: 50 } },
  ] as const

  it("is shown at those moments while the quote is fresh", () => {
    for (const { reason, now, over } of MOMENTS) {
      const fresh = quoteAt(now - THRESHOLDS.maxQuoteAgeMs, over)
      const drawn = buttonsFor(inputsAt(now, fresh))
      expect(drawn.reason).toBe(reason)
      expect(drawn.text, reason).toContain("Buy YES on Kalshi 55¢")
      expect(drawn.text, reason).toContain("Buy NO on Kalshi 47¢")
    }
  })

  it("is gone at those moments once the quote is older than the engine trades on", () => {
    for (const { reason, now, over } of MOMENTS)
      // 15 seconds is how long the desk keeps passing a quote on.
      for (const age of [THRESHOLDS.maxQuoteAgeMs + 1, 8_000, 15_000]) {
        const drawn = buttonsFor(inputsAt(now, quoteAt(now - age, over)))
        // The reason still does not mention the age, so the card must not go by it.
        expect(drawn.reason).toBe(reason)
        expect(drawn.text, `${reason}, ${age} ms`).not.toContain("¢")
        expect(drawn.text).toContain("Price out of date")
      }
  })

  it("is the price of the call when the engine makes one", () => {
    const now = OPEN + 8 * MINUTE
    const drawn = buttonsFor(inputsAt(now, quoteAt(now)))
    expect(drawn.reason).toBe("trade")
    expect(drawn.text).toContain("Buy YES on Kalshi 55¢")
  })
})
