import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  CallCard,
  PRICE_STANDS_MS,
  standsBehind,
} from "@ktrader/ui/kit/call-card"
import type {
  MarketName,
  NoTradeReason,
  Score,
  Verdict,
} from "@ktrader/ui/lib/contract"
import { NO_TRADE_WORDS } from "@ktrader/ui/lib/words"

/** 9 December 2026, 2:15 PM in New York. */
const OPEN = Date.UTC(2026, 11, 9, 19, 15)
const MINUTE = 60_000
/** When the desk was put together. */
const READ = OPEN + 8 * MINUTE

const market: MarketName = {
  ticker: "SAMPLE",
  kind: "updown",
  title: "",
  label: "Up",
  openTs: OPEN,
  closeTs: OPEN + 15 * MINUTE,
  floorStrike: 50_000,
  capStrike: null,
}

const buy: Verdict = {
  kind: "trade",
  side: "yes",
  price: 5500,
  maxPrice: 5800,
  edge: 627,
  contracts: 160,
}
const waiting = (reason: NoTradeReason): Verdict => ({ kind: "wait", reason })
const REASONS = Object.keys(NO_TRADE_WORDS) as NoTradeReason[]
const VERDICTS = [buy, ...REASONS.map(waiting)]
const nameOf = (verdict: Verdict): string =>
  verdict.kind === "trade" ? "trade" : verdict.reason

const scoreOf = (verdict: Verdict): Score => ({
  ticker: "SAMPLE",
  ts: READ,
  model: 0.67,
  market: 0.54,
  blended: 0.63,
  modelWeight: 0.6,
  edgeYes: 627,
  edgeNo: -1173,
  verdict,
})

/** What each of the two buttons says, YES first. */
function buttons(
  verdict: Verdict,
  quote: { bid: number | null; ask: number | null; ts: number } | null
): string[] {
  const markup = renderToStaticMarkup(
    <CallCard
      market={market}
      quote={quote}
      score={scoreOf(verdict)}
      plan={null}
      now={READ}
      href="https://kalshi.com/markets/sample"
    />
  )
  return [...markup.matchAll(/<a [^>]+>(.*?)<\/a>/g)].map(([, inside = ""]) =>
    inside
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  )
}

const quoteAged = (ms: number) => ({ bid: 5300, ask: 5500, ts: READ - ms })

describe("the prices on the buttons", () => {
  it("are shown while the desk stands behind them, whatever the reason for waiting", () => {
    for (const verdict of VERDICTS.filter(
      (verdict) => nameOf(verdict) !== "stale_data"
    ))
      expect(
        buttons(verdict, quoteAged(PRICE_STANDS_MS)),
        nameOf(verdict)
      ).toEqual([
        "Buy YES on Kalshi 55¢ (opens in a new tab)",
        "Buy NO on Kalshi 47¢ (opens in a new tab)",
      ])
  })

  it("are gone as soon as they are older than that, whatever the reason for waiting", () => {
    const outOfDate = [
      "Buy YES Price out of date (opens in a new tab)",
      "Buy NO Price out of date (opens in a new tab)",
    ]
    // Up to 15 seconds old is what the desk still passes on.
    for (const age of [PRICE_STANDS_MS + 1, 5_000, 15_000])
      for (const verdict of VERDICTS)
        expect(
          buttons(verdict, quoteAged(age)),
          `${nameOf(verdict)}, ${age} ms old`
        ).toEqual(outOfDate)
  })

  it("were the ones a review found too old: no offer, closing and just opened", () => {
    for (const reason of ["no_quote", "closing", "just_opened"] as const)
      for (const text of buttons(waiting(reason), quoteAged(14_000)))
        expect(text, reason).not.toContain("¢")
  })

  it("are gone when the desk calls its data out of date, however new the quote looks", () => {
    for (const text of buttons(waiting("stale_data"), quoteAged(0)))
      expect(text).toContain("Price out of date")
  })

  it("are not taken from a quote stamped in the future", () => {
    for (const text of buttons(buy, quoteAged(-PRICE_STANDS_MS - 1)))
      expect(text).toContain("Price out of date")
  })

  it("say so when the desk has no price at all", () => {
    expect(buttons(waiting("no_quote"), null)).toEqual([
      "Buy YES No price right now (opens in a new tab)",
      "Buy NO No price right now (opens in a new tab)",
    ])
  })

  it("say which side nobody is selling when the price is fresh", () => {
    expect(
      buttons(waiting("no_quote"), { bid: null, ask: 5500, ts: READ })
    ).toEqual([
      "Buy YES on Kalshi 55¢ (opens in a new tab)",
      "Buy NO No offer now (opens in a new tab)",
    ])
  })
})

describe("standing behind a price", () => {
  const score = scoreOf(waiting("closing"))

  it("lasts exactly as long as the limit", () => {
    expect(standsBehind({ ts: READ - PRICE_STANDS_MS }, score)).toBe(true)
    expect(standsBehind({ ts: READ - PRICE_STANDS_MS - 1 }, score)).toBe(false)
  })

  it("needs a price and a time that can be read", () => {
    expect(standsBehind(null, score)).toBe(false)
    expect(standsBehind({ ts: Number.NaN }, score)).toBe(false)
    expect(standsBehind({ ts: READ }, { ...score, ts: Number.NaN })).toBe(false)
  })
})
