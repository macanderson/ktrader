import type { Impact, NewsTopic } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { rate, RULES } from "./rules"
import { words } from "./words"

type Example = [headline: string, impact: Impact | null, ...topics: NewsTopic[]]

/** All made up. */
const PRESS: Example[] = [
  ["Fed calls an unscheduled meeting", 2, "rates"],
  ["Fed cuts rates by a quarter point", 2, "rates"],
  ["Fed delivers a half-point cut", 2, "rates"],
  ["President fires Fed chair", 2, "rates"],
  ["President names next Fed chair", 2, "rates"],
  ["Fed official sees inflation cooling", 1, "rates", "inflation"],
  ["US payrolls rise more than economists thought", 1, "jobs"],
  ["GDP grew at a 3% pace", 1, "market"],
  ["Senate passes bill on bitcoin custody", 2, "regulation"],
  ["Judge dismisses case against crypto lender", 2, "regulation"],
  ["SEC meets crypto executives", 1, "regulation"],
  ["President signs order for a bitcoin reserve", 2, "regulation"],
  ["China bans crypto trading", 2, "regulation"],
  ["Crypto exchange founder arrested", 2, "regulation"],
  ["CFTC to reshape prediction markets", 2, "regulation"],
  ["Kalshi barred in Nevada", 2, "regulation"],
  ["Kalshi halts trading after a glitch", 2, "exchange"],
  ["Kalshi says customer data was stolen in a breach", 2, "exchange"],
  ["Coinbase suspends withdrawals", 2, "exchange"],
  ["Kraken pauses trading", 2, "exchange"],
  ["Crypto fund pauses withdrawals", 2, "exchange"],
  ["Bybit hacked", 2, "exchange"],
  ["Hackers drain $320 million from crypto bridge", 2, "exchange"],
  ["Thieves steal $2 million in crypto", 1, "exchange"],
  ["Crypto broker files for bankruptcy", 2, "exchange"],
  ["Tether loses its peg to the dollar", 2, "exchange"],
  ["USDC trades below $1", 2, "exchange"],
  ["US government moves seized bitcoin", 2, "regulation", "market"],
  ["Bitcoin ETFs see $1.4 billion outflow", 2, "market"],
  ["Bitcoin ETFs see $282 million rebound", 1, "market"],
  ["Company sells $2 billion of bitcoin", 2, "market"],
  ["Company sells some of its bitcoin", 1, "market"],
  ["$10 billion of crypto bets liquidated", 2, "market"],
  ["Crypto selloff erases $90 billion", 2, "market"],
  ["Retailer buys more bitcoin", 1, "market"],
  ["Bitcoin climbs past $60,000", 1, "market"],
  ["Bank run spreads across the country", 2, "market"],
  ["Bank collapses overnight", 2, "market"],
  ["Failed bank finds a buyer", 2, "market"],
  ["Government guarantees all deposits", 2, "market"],
  ["$5 billion in bitcoin options expire", 1, "options"],
  ["Bitcoin developers fix critical bug", 2, "network"],
  ["Bitcoin mining difficulty drops 6%", 1, "market", "network"],
  ["Iran agrees to ceasefire", 2, "politics"],
  ["White House doubles tariffs on steel", 2, "politics"],
  ["Trade war escalates", 2, "politics"],
  ["Tariffs weigh on toy makers", 1, "politics"],
  ["Debt ceiling deadline nears", 2, "politics"],
  ["Moody's downgrades US debt", 2, "politics"],
  ["Inflation fears as US doubles tariffs", 2, "inflation", "politics"],

  // Words that are noise elsewhere, in real news.
  ["State-sponsored hackers steal $1 billion in crypto", 2, "exchange"],
  ["Kalshi suspended by state regulators", 2, "regulation", "exchange"],
  ["Court opinion clears event contracts", 2, "regulation"],
  ["SEC tells crypto funds how to report", 1, "regulation"],
  ["Bitcoin drops, a first this year in quiet trading", 1, "market"],
  ["Traders digest a jump in inflation", 1, "inflation"],

  // Nothing has happened yet, or it is about other coins.
  ["Fed could cut rates in March", 1, "rates"],
  ["Will the Fed cut rates?", 1, "rates"],
  ["SEC approves Solana fund rule for crypto", 1, "regulation"],
  ["SEC approves a Bitcoin Cash fund", 1, "regulation"],

  // Not for us.
  ["Coach suspended after the game", null],
  ["Bank opens a new branch", null],

  // Words are not meaning, so some nonsense gets through.
  ["Fed up with rates of tooth decay", 1, "rates"],
]

/** Every one of these would count if the noise were not taken out first. */
const NOISE = [
  "Bitcoin price prediction: how high can it climb",
  "Here's why bitcoin fell",
  "Here’s why bitcoin fell",
  "Bitcoin exchange hacked: weekly digest",
  "Opinion | The Fed should cut rates",
  "How to buy bitcoin",
  "The year in crypto: hacks and lawsuits",
]

const OFFICIAL: Example[] = [
  ["SEC: SEC approves a Bitcoin Cash fund", 2, "regulation"],
  [
    "CFTC: CFTC approves bitcoin cash-settled options",
    3,
    "regulation",
    "options",
  ],
  ["Federal Reserve: Federal Reserve issues FOMC statement", 3, "rates"],
  ["Federal Reserve: Emergency lending facility announced", 3, "rates"],
  ["Federal Reserve: Minutes of the discount rate meetings", 2, "rates"],
  ["BEA: Personal Income and Outlays, November 2026", 2, "inflation"],
  ["BEA: GDP (Third Estimate) and GDP by Industry", 1, "market"],
  ["BEA: GDP by County, 2025", null],
  ["SEC: Statement on the approval of spot bitcoin funds", 3, "regulation"],
  ["SEC: Request for comment on crypto custody", 1, "regulation"],
  ["SEC: Custody of crypto by state trust companies", 1, "regulation"],
  ["CFTC: Final rule concerning event contracts", 2, "regulation"],
  ["White House: Adjusting imports of copper", 2, "politics"],
  ["White House: Tariffs that would protect steel", 2, "politics"],
  ["White House: Message on a public holiday", null],
]

const rowsFor = (headline: string) =>
  RULES.filter(({ all }) => all.every((list) => list.test(headline)))

describe("rate", () => {
  it.each(PRESS)("press: %s", (headline, impact, ...topics) => {
    expect(rate(headline, "press")).toEqual(impact && { impact, topics })
  })

  it.each(NOISE)("noise: %s", (headline) => {
    expect(rowsFor(headline)).not.toEqual([])
    expect(rate(headline, "press")).toBeNull()
  })

  it.each(OFFICIAL)("office: %s", (headline, impact, ...topics) => {
    expect(rate(headline, "official")).toEqual(impact && { impact, topics })
  })

  it("has an example for every row", () => {
    const used = [...PRESS, ...OFFICIAL].flatMap(([headline]) =>
      rowsFor(headline)
    )
    expect(RULES.filter((rule) => !used.includes(rule))).toEqual([])
  })
})

describe("words", () => {
  it("finds whole words in any case", () => {
    expect(words("ban | sec").test("SEC lifts it")).toBe(true)
    expect(words("ban | sec").test("A bank in seconds")).toBe(false)
  })

  it("takes a star for any ending", () => {
    expect(words("halt*").test("Trading halted")).toBe(true)
    expect(words("halt*").test("Asphalt")).toBe(false)
  })

  it("takes a dot and a dollar sign as they are", () => {
    expect(words("crypto.com").test("cryptoXcom")).toBe(false)
    expect(words("below $1").test("It fell below $1.")).toBe(true)
    expect(words("below $1").test("It fell below $100")).toBe(false)
  })
})
