import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { CalibrationChart } from "@ktrader/ui/kit/calibration-chart"
import { CallCard } from "@ktrader/ui/kit/call-card"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { FeedBadge } from "@ktrader/ui/kit/feed-badge"
import { LadderTable } from "@ktrader/ui/kit/ladder-table"
import { LandingChart } from "@ktrader/ui/kit/landing-chart"
import { OddsCompare } from "@ktrader/ui/kit/odds-compare"
import { PickTable } from "@ktrader/ui/kit/pick-table"
import { ReasonText } from "@ktrader/ui/kit/reason-text"
import { SettlingStrip } from "@ktrader/ui/kit/settling-strip"
import { SetupNotice } from "@ktrader/ui/kit/setup-notice"
import { SizeSplit } from "@ktrader/ui/kit/size-split"
import { StatTile } from "@ktrader/ui/kit/stat-tile"
import { TradeTape } from "@ktrader/ui/kit/trade-tape"
import type {
  ContractRow,
  FeedState,
  MarketName,
  NoTradeReason,
  ParentOrder,
  Plan,
  Score,
  Verdict,
} from "@ktrader/ui/lib/contract"
import { FEED_WORDS } from "@ktrader/ui/lib/words"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))

/** 9 December 2026, 2:15 PM in New York. */
const OPEN = Date.UTC(2026, 11, 9, 19, 15)
const MINUTE = 60_000
const HREF = "https://kalshi.com/markets/sample"

/** The words a reader gets, without the markup around them. */
const plainText = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ")
    .replace(/ (?=[,.%¢])/g, "")
    .trim()

const words = (element: React.ReactElement): string =>
  plainText(renderToStaticMarkup(element))

const updown: MarketName = {
  ticker: "SAMPLE",
  kind: "updown",
  title: "",
  label: "Up",
  openTs: OPEN,
  closeTs: OPEN + 15 * MINUTE,
  floorStrike: 50_000,
  capStrike: null,
}

const scoreOf = (verdict: Verdict, over: Partial<Score> = {}): Score => ({
  ticker: "SAMPLE",
  ts: OPEN,
  model: 0.67,
  market: 0.54,
  blended: 0.63,
  modelWeight: 0.6,
  edgeYes: 627,
  edgeNo: -1173,
  verdict,
  ...over,
})

const buy: Verdict = {
  kind: "trade",
  side: "yes",
  price: 5500,
  maxPrice: 5800,
  edge: 627,
  contracts: 160,
}

/** Up is worth 63¢. */
const planUp: Plan = {
  finish: "yes",
  finishOdds: 0.63,
  side: "yes",
  odds: 0.63,
  edge: 627,
  buyUpTo: 5800,
  sellFrom: 6500,
  proven: true,
  basis: {
    ktrader: 0.67,
    kalshi: 0.54,
    weight: 0.6,
    low: 0.59,
    high: 0.67,
    confidence: "backed",
  },
}
/** The same without results behind it. */
const notProven = (plan: Plan): Plan => ({
  ...plan,
  proven: false,
  basis: {
    ...plan.basis,
    weight: 0,
    low: null,
    high: null,
    confidence: "unproven",
  },
})

describe("CallCard", () => {
  const card = (
    score: Score,
    {
      now = OPEN + 8 * MINUTE,
      quote = { bid: 5300, ask: 5500 },
      plan = null,
    }: {
      now?: number | null
      quote?: { bid: number | null; ask: number | null }
      plan?: Plan | null
    } = {}
  ) => (
    <CallCard
      market={updown}
      quote={{ ...quote, ts: score.ts }}
      score={score}
      plan={plan}
      now={now}
      href={HREF}
    />
  )

  it("says up in a word, with the odds, the price, the edge and what to buy", () => {
    const text = words(card(scoreOf(buy), { plan: planUp }))
    for (const part of [
      "Buy now UP",
      "Odds up 63%",
      "Kalshi price 55¢",
      "+6.3¢",
      "Likely finish up 63% likely",
      "Buy YES at 58¢ or less",
      "Sell YES at 65¢ or more",
      "160 Costs $88.00 + fee",
      "For $100, at half the Kelly stake.",
      "Expected +$10.03",
      "07:00",
    ])
      expect(text).toContain(part)
  })

  it("turns the odds and the price around for a call on down", () => {
    const text = words(
      card(
        scoreOf(
          {
            kind: "trade",
            side: "no",
            price: 5900,
            maxPrice: 6100,
            edge: 531,
            contracts: 85,
          },
          { blended: 0.34 }
        ),
        { quote: { bid: 4100, ask: 4200 } }
      )
    )
    for (const part of ["DOWN", "Odds down 66%", "Kalshi price 59¢", "+5.3¢"])
      expect(text).toContain(part)
  })

  it("opens the exact contract from both buttons, in a new tab", () => {
    const links = [
      ...renderToStaticMarkup(card(scoreOf(buy))).matchAll(/<a [^>]+>/g),
    ].map(([link]) => link)
    expect(links).toHaveLength(2)
    // Only the side of the call is filled.
    expect(links[0]).toContain("bg-up-solid")
    expect(links[1]).not.toContain("bg-down-solid")
    for (const link of links) {
      expect(link).toContain(`href="${HREF}"`)
      expect(link).toContain('target="_blank"')
      expect(link).toContain('rel="noopener noreferrer"')
    }
  })

  it("stays calm and gives the reason while waiting", () => {
    const element = card(
      scoreOf(
        { kind: "wait", reason: "fair_price" },
        { blended: 0.55, edgeYes: -173, edgeNo: -373 }
      )
    )
    const text = words(element)
    expect(text).toContain("WAIT The price is fair")
    expect(text).toContain("−1.7¢")
    expect(renderToStaticMarkup(element)).toContain('data-tone="wait"')
  })

  describe("while waiting", () => {
    const waiting = scoreOf({ kind: "wait", reason: "unproven" })
    const down: Plan = {
      finish: "no",
      finishOdds: 0.7,
      side: "no",
      odds: 0.7,
      edge: 120,
      buyUpTo: 6700,
      sellFrom: 7200,
      proven: true,
      basis: { ...planUp.basis, ktrader: 0.75, kalshi: 0.54 },
    }

    it("names the side ktrader leans to and its prices, and still makes no call", () => {
      const element = card(waiting, { plan: down })
      const text = words(element)
      for (const part of [
        "Wait, but leaning DOWN The edge is not proven",
        "Odds down 70%",
        "Kalshi price 47¢",
        "+1.2¢",
        "Likely finish down 70% likely",
        "Buy NO at 67¢ or less",
        "Sell NO at 72¢ or more",
        "The call is wait.",
      ])
        expect(text).toContain(part)
      const markup = renderToStaticMarkup(element)
      expect(markup).toContain('data-tone="wait"')
      expect(markup).not.toMatch(/bg-(up|down)-solid text/)
    })

    it("says when the prices rest on odds that results have not backed", () => {
      const element = card(waiting, { plan: notProven(down) })
      const text = words(element)
      expect(text).toContain("so this is not a call")
      expect(text).toContain("Wait, not proven. Leaning DOWN")
      expect(text).toContain("Confidence Not proven")
      expect(text).toContain("Our weight 0%")
      expect(text).toContain("How often a pick like this is right is not known")
      // Without results behind them the odds make no promise about being wrong.
      expect(text).not.toContain("in 100")
    })

    it("says what the odds are made of and how sure they are", () => {
      const text = words(card(waiting, { plan: planUp }))
      for (const part of [
        "Confidence Backed by results",
        "ktrader says 67% for up",
        "Kalshi says 54% for up",
        "Our weight 60%",
        "Likely 59–67%",
        "about 37 in 100 picks are wrong",
      ])
        expect(text).toContain(part)
    })

    it("owns up when the difference from Kalshi may be luck", () => {
      const basis = { ...planUp.basis, low: 0.5, confidence: "margin" } as const
      const text = words(card(waiting, { plan: { ...planUp, basis } }))
      expect(text).toContain("Confidence Within the margin of error")
      expect(text).toContain("the difference may be luck")
    })

    it("blames no past results when Kalshi has no price", () => {
      const unproven = notProven(planUp)
      const plan: Plan = {
        ...unproven,
        buyUpTo: null,
        sellFrom: null,
        basis: { ...unproven.basis, kalshi: null, confidence: "unknown" },
      }
      const noPrice = scoreOf({ kind: "wait", reason: "no_quote" })
      const text = words(card(noPrice, { plan }))
      expect(text).toContain("Confidence Not known right now")
      expect(text).toContain("Our weight – not available")
      expect(text).not.toContain("not proven")
      expect(text).not.toContain("no weight")
    })

    it("names no price to buy at while no trade is allowed", () => {
      const blocked: [NoTradeReason, string][] = [
        ["news_window", "Near event"],
        ["just_opened", "Just opened"],
        ["closing", "Too late"],
        ["wide_spread", "Wide spread"],
      ]
      for (const [reason, word] of blocked) {
        const score = scoreOf({ kind: "wait", reason })
        const text = words(card(score, { plan: planUp }))
        expect(text).toContain(`Buy YES at ${word} not now`)
        expect(text).not.toContain("58¢")
        // Whoever holds the contract can still sell it.
        expect(text).toContain("Sell YES at 65¢ or more")
        expect(text).toContain("no moment to buy")
      }
    })

    it("says so when past results speak against its odds", () => {
      const unproven = notProven(planUp)
      const plan: Plan = {
        ...unproven,
        buyUpTo: null,
        sellFrom: null,
        basis: { ...unproven.basis, weight: -0.2, confidence: "against" },
      }
      const text = words(card(waiting, { plan }))
      for (const part of [
        "Wait, not proven. Leaning UP",
        "Confidence Results speak against it",
        "Our weight −20%",
        "have done worse than Kalshi's price",
        "Buy YES at – not available",
      ])
        expect(text).toContain(part)
      expect(text).not.toContain("no weight")
    })

    it("does not call a side cheap that only holds on near 50%", () => {
      const plan: Plan = {
        ...planUp,
        finish: "no",
        finishOdds: 0.505,
        odds: 0.495,
        edge: -220,
      }
      const text = words(card(waiting, { plan }))
      expect(text).toContain("Wait, close to even. Leaning UP")
      expect(text).toContain("Too close to even to call")
      expect(text).not.toContain("cheap")
    })

    it("does not call the cheap side the likely one", () => {
      const cheap: Plan = { ...planUp, side: "no", odds: 0.37 }
      expect(words(card(waiting, { plan: cheap }))).toContain(
        "Wait, but the cheap side is DOWN"
      )
      const unlikely: Plan = { ...planUp, finish: "no", finishOdds: 0.6 }
      expect(words(card(scoreOf(buy), { plan: unlikely }))).toContain(
        "Buy now, the less likely side UP"
      )
    })

    it("says when the cheap side is not the likely one", () => {
      const plan: Plan = { ...planUp, side: "no", odds: 0.37 }
      expect(words(card(waiting, { plan }))).toContain(
        "A result of up is more likely, but down costs less"
      )
    })

    it("tells to hold when no price beats the result, and shows no price it cannot rely on", () => {
      const held = { ...down, sellFrom: null }
      expect(words(card(waiting, { plan: held }))).toContain(
        "Sell NO at Hold to the result"
      )
      const none = { ...held, buyUpTo: null }
      const text = words(card(waiting, { plan: none }))
      expect(text).toContain("Buy NO at – not available")
      expect(text).toContain("Sell NO at – not available")
    })
  })

  it("makes no call on a contract that has ended", () => {
    const text = words(card(scoreOf(buy), { now: updown.closeTs }))
    expect(text).toContain("CLOSED The contract has ended")
    expect(text).toContain("See the result on Kalshi")
    expect(text).not.toMatch(/Buy YES|Buy NO|Likely finish|\+6\.3/)
  })

  it("says which coin has no odds, in the price model's own sentence", () => {
    const waits = scoreOf({ kind: "wait", reason: "no_model" })
    const named = words(
      <CallCard
        market={{ ...updown, coin: "NEAR" }}
        quote={{ bid: 5300, ask: 5500, ts: waits.ts }}
        score={waits}
        plan={null}
        now={OPEN + 8 * MINUTE}
        href={HREF}
      />
    )
    expect(named).toContain("No odds for this coin")
    expect(named).toContain(
      "The price model has no numbers for NEAR yet, so NEAR gets no odds of our own. Fit them with research/model/export_coins.py."
    )
    // Kalshi's prices are still good, so the buttons keep them.
    expect(named).toContain("Buy YES on Kalshi 55¢")
    // A card that was not told the coin says it without a name.
    const plain = words(card(waits))
    expect(plain).toContain("No odds for this coin")
    expect(plain).toContain("The price model has no numbers for this coin yet")
    expect(plain).not.toContain("NEAR")
  })

  it("puts no price on the buttons when the prices are out of date", () => {
    const text = words(card(scoreOf({ kind: "wait", reason: "stale_data" })))
    const button = "Price out of date (opens in a new tab)"
    expect(text).toContain(`Buy YES ${button} Buy NO ${button}`)
  })

  it("says when nobody is selling a side", () => {
    const text = words(
      card(scoreOf({ kind: "wait", reason: "no_quote" }), {
        quote: { bid: null, ask: 5500 },
      })
    )
    expect(text).toContain("Buy NO No offer now")
    expect(text).toMatch(/Buy YES on Kalshi 55¢/)
  })

  it("shows no time before the browser knows it", () => {
    expect(words(card(scoreOf(buy), { now: null }))).not.toMatch(/\d\d:\d\d\b/)
  })
})

describe("LadderTable", () => {
  const row = (
    floorStrike: number | null,
    capStrike: number | null = null,
    verdict: Verdict = { kind: "wait", reason: "fair_price" }
  ): ContractRow => ({
    spec: {
      ...updown,
      ticker: `SAMPLE-${floorStrike}`,
      kind: capStrike === null ? "above" : "range",
      floorStrike,
      capStrike,
      closeTs: OPEN + 45 * MINUTE,
    },
    quote: {
      ticker: "SAMPLE",
      ts: OPEN,
      bid: 2000,
      bidQty: 100,
      ask: 2200,
      askQty: 100,
      last: null,
    },
    score: scoreOf(verdict, { blended: 0.31, edgeYes: 780, edgeNo: -1210 }),
    plan: null,
  })
  const levels = [row(50_300), row(50_200), row(50_100)]
  const table = (rows: ContractRow[], price: number | null) => (
    <LadderTable
      rows={rows}
      price={price}
      linkTo={(ticker) => `${HREF}/${ticker}`}
    />
  )
  /** The strikes and the Bitcoin line, from top to bottom. */
  const order = (rows: ContractRow[], price: number) =>
    [
      ...words(table(rows, price)).matchAll(
        /Bitcoin \$[\d,.]+|\$[\d,]+(?:–[\d,]+)?(?= )/g
      ),
    ].map(([found]) => found)

  it("puts Bitcoin between the levels it is between", () => {
    expect(order(levels, 50_113.42)).toEqual([
      "$50,300",
      "$50,200",
      "Bitcoin $50,113.42",
      "$50,100",
    ])
    expect(order(levels, 51_000)[0]).toBe("Bitcoin $51,000.00")
    expect(order(levels, 49_000).at(-1)).toBe("Bitcoin $49,000.00")
  })

  it("says which range Bitcoin is in", () => {
    const ranges = [row(50_200, 50_299.99), row(50_100, 50_199.99)]
    expect(order(ranges, 50_113.42)).toEqual([
      "$50,200–50,300",
      "Bitcoin $50,113.42",
      "$50,100–50,200",
    ])
    expect(words(table(ranges, 50_113.42))).toContain(
      "$50,113.42 is in the range below"
    )
    expect(words(table(ranges, 51_000))).not.toContain("in the range below")
  })

  it("puts a price on the edge of two ranges into the one that pays for it", () => {
    const ranges = [row(50_200, 50_299.99), row(50_100, 50_199.99)]
    // The cap of the lower range still pays, and so does the floor of the upper one.
    expect(order(ranges, 50_199.99)).toEqual([
      "$50,200–50,300",
      "Bitcoin $50,199.99",
      "$50,100–50,200",
    ])
    expect(order(ranges, 50_200)[0]).toBe("Bitcoin $50,200.00")
    // Half a cent between the two counts for the range that it rounds to.
    expect(order(ranges, 50_199.996)[0]).toBe("Bitcoin $50,200.00")
    for (const price of [50_199.99, 50_199.994, 50_199.996, 50_200])
      expect(words(table(ranges, price))).toContain("is in the range below")
  })

  describe("with only some of the rows", () => {
    // $52,500 down to $50,100, like the 25 levels the live feed follows.
    const many = Array.from({ length: 25 }, (_, i) => row(52_500 - i * 100))
    const shown = (price: number | null, most = 13) =>
      words(
        <LadderTable
          rows={many}
          most={most}
          price={price}
          linkTo={(ticker) => ticker}
        />
      ).match(/\$5\d,\d{3}(?= \d)/g) ?? []

    it("shows the middle and stays there while the price wanders", () => {
      const middle = shown(51_310)
      expect(middle).toHaveLength(13)
      expect(middle.at(0)).toBe("$51,900")
      expect(middle.at(-1)).toBe("$50,700")
      for (const price of [50_960, 51_190, 51_610, null])
        expect(shown(price)).toEqual(middle)
    })

    it("goes along when the price gets close to the end", () => {
      expect(shown(50_710)).toContain("$50,500")
      expect(shown(51_890)).toContain("$52,100")
      expect(shown(49_000).at(-1)).toBe("$50,100")
      expect(shown(60_000).at(0)).toBe("$52,500")
      expect(shown(60_000)).toHaveLength(13)
    })

    it("shows everything when there is less than that", () => {
      expect(shown(51_310, 40)).toHaveLength(25)
    })
  })

  it("names the side and the price of every link", () => {
    const markup = renderToStaticMarkup(table(levels, null))
    expect(markup).toContain(
      'aria-label="$50,300: YES at 22 cents, opens Kalshi in a new tab"'
    )
    expect(markup).toContain(`href="${HREF}/SAMPLE-50300"`)
    expect(markup).not.toContain("Bitcoin <")
  })

  it("names no side for an edge that rounds to nothing", () => {
    const text = (edgeYes: number) => {
      const level = row(50_300)
      const score = { ...level.score, edgeYes }
      return words(table([{ ...level, score }], null))
    }
    expect(text(6)).toContain("YES +0.1")
    expect(text(4)).not.toContain("YES 0.0")
    expect(text(4)).toContain(" 0.0 ")
  })

  it("keeps room for the side in a narrow table, so that the columns stay where they are", () => {
    const room = (edgeYes: number) => {
      const level = row(50_300)
      const score = { ...level.score, edgeYes }
      return renderToStaticMarkup(table([{ ...level, score }], null)).match(
        /<span class="inline-block min-w-6 [^"]*">([^<]*)<\/span>/
      )?.[1]
    }
    expect(room(6)).toBe("YES")
    expect(room(4)).toBe("")
  })

  it("fills the edge only of a contract worth buying", () => {
    const filled = (verdict: Verdict) =>
      renderToStaticMarkup(table([row(50_300, null, verdict)], null)).split(
        "bg-up-solid"
      ).length - 1
    // Once in the column of a narrow table, once in the YES column of a wide one.
    expect(filled(buy)).toBe(2)
    expect(filled({ kind: "wait", reason: "unproven" })).toBe(0)
  })
})

describe("PickTable", () => {
  const likelyNo: Plan = {
    finish: "no",
    finishOdds: 0.69,
    side: "yes",
    odds: 0.31,
    edge: 780,
    buyUpTo: 2700,
    sellFrom: 3300,
    proven: true,
    basis: planUp.basis,
  }
  const row = (
    plan: Plan | null,
    verdict: Verdict = { kind: "wait", reason: "fair_price" },
    spec: Partial<MarketName> = {}
  ): ContractRow => ({
    spec: { ...updown, kind: "above", floorStrike: 50_300, ...spec },
    quote: {
      ticker: "SAMPLE",
      ts: OPEN,
      bid: 2000,
      bidQty: 100,
      ask: 2200,
      askQty: 100,
      last: null,
    },
    score: scoreOf(verdict),
    plan,
  })
  const table = (rows: ContractRow[], price: number | null = null) => (
    <PickTable
      caption="Picks"
      rows={rows}
      price={price}
      linkTo={(ticker) => `${HREF}/${ticker}`}
    />
  )

  it("shows the likely finish, the side to buy and both prices", () => {
    const text = words(table([row(likelyNo)]))
    expect(text).toContain("$50,300 (opens Kalshi in a new tab) NO 69%")
    expect(text).toContain("22¢ YES 27¢ 33¢ +7.8")
    expect(renderToStaticMarkup(table([row(likelyNo)]))).toContain(
      `href="${HREF}/SAMPLE"`
    )
  })

  it("fills in only a call, and says so in a word", () => {
    const filled = (verdict?: Verdict) =>
      renderToStaticMarkup(table([row(likelyNo, verdict)])).includes(
        "bg-up-solid"
      )
    expect(filled(buy)).toBe(true)
    expect(filled()).toBe(false)
    expect(words(table([row(likelyNo, buy)]))).toContain("Buy YES 27¢")
  })

  it("says up for a 15-minute contract, and which side to buy on Kalshi", () => {
    const text = words(table([row(planUp, undefined, { kind: "updown" })]))
    expect(text).toContain("UP 63%")
    expect(text).toContain("YES 58¢ 65¢")
  })

  it("marks prices that rest on odds without results behind them", () => {
    expect(words(table([row(notProven(likelyNo))]))).toContain("NO 69%*")
    expect(words(table([row(likelyNo)]))).not.toContain("%*")
  })

  it("says the same under the table whatever the rows say, so that nothing below it moves", () => {
    const below = (plan: Plan, verdict?: Verdict) =>
      plainText(
        renderToStaticMarkup(table([row(plan, verdict)])).split(
          "</table>"
        )[1] ?? ""
      )
    const always = below(likelyNo)
    expect(always).toContain("* Not proven")
    expect(always).toContain("says why to wait")
    expect(always).toContain("which results do not back")
    expect(below(notProven(likelyNo))).toBe(always)
    expect(below(likelyNo, { kind: "wait", reason: "closing" })).toBe(always)
  })

  it("gives the reason instead of a price to buy at while no trade is allowed", () => {
    const blocked: [NoTradeReason, string][] = [
      ["news_window", "Near event"],
      ["just_opened", "Just opened"],
      ["closing", "Too late"],
      ["wide_spread", "Wide spread"],
      ["no_quote", "No price"],
      ["stale_data", "Old price"],
      ["no_model", "No odds"],
      ["no_room", "No room"],
    ]
    for (const [reason, word] of blocked) {
      const text = words(table([row(likelyNo, { kind: "wait", reason })]))
      expect(text).toContain(`${word} 33¢`)
      expect(text).not.toContain("27¢")
    }
    // These two are about the price itself, so the price to wait for stays.
    for (const reason of ["fair_price", "unproven"] as const) {
      const text = words(table([row(likelyNo, { kind: "wait", reason })]))
      expect(text).toContain("YES 27¢")
    }
  })

  it("invents nothing for a contract without odds", () => {
    const text = words(table([row(null)]))
    expect(text).not.toMatch(/\d%|\d¢/)
  })

  it("says where to sell a contract that is not worth buying", () => {
    const plan = { ...likelyNo, buyUpTo: null, sellFrom: 500 }
    expect(words(table([row(plan)]))).toContain("22¢ – not available 5¢")
    expect(words(table([row({ ...plan, sellFrom: null })]))).not.toContain(
      "Hold"
    )
  })

  it("tells to hold when no price beats the result", () => {
    const text = words(table([row({ ...likelyNo, sellFrom: null })]))
    expect(text).toContain("YES 27¢ Hold")
  })

  it("marks where Bitcoin is", () => {
    const text = words(
      table(
        [row(likelyNo), row(likelyNo, undefined, { floorStrike: 50_100 })],
        50_200
      )
    )
    expect(text).toMatch(/\$50,300 .*Bitcoin \$50,200\.00.*\$50,100 /)
  })
})

describe("the final minute", () => {
  const { closeTs } = updown
  const strip = (readings: number, average: number, needed: number | null) =>
    words(
      <SettlingStrip
        settling={{ readings, average, needed }}
        target={50_075.22}
        closeTs={closeTs}
        now={closeTs - (60 - readings) * 1_000}
      />
    )
  const early = (now: number | null, target: number | null = 50_075.22) =>
    words(
      <SettlingStrip
        settling={null}
        target={target}
        closeTs={closeTs}
        now={now}
      />
    )

  it("says beforehand when it starts and what will count", () => {
    const text = early(closeTs - 5 * MINUTE)
    expect(text).toContain("Starts in 04:00")
    expect(text).toContain(
      "The average of 60 readings, one a second, is the result."
    )
    expect(text).toContain("Up wins at $50,075.22 or above.")
    expect(text).not.toContain("so far")
    expect(early(null)).toContain("Starts in --:--")
  })

  it("compares and shows a cheap coin in all the decimals it settles on", () => {
    const text = words(
      <SettlingStrip
        settling={{ readings: 40, average: 2.12338, needed: 2.1236 }}
        target={2.1235}
        decimals={4}
        closeTs={closeTs}
        now={closeTs - 20_000}
      />
    )
    // In whole cents both are $2.12, and the average would count as level with the target.
    expect(text).toContain(
      "Average so far $2.1234, below the target. The rest has to average above $2.1236 to change the result."
    )
  })

  it("compares the average in whole cents, as Kalshi does", () => {
    const end = strip(60, 50_075.2163, null)
    expect(end).toContain("Average $50,075.22, level with the target.")
    expect(end).not.toContain("below")
    expect(strip(60, 50_075.2149, null)).toContain(
      "Average $50,075.21, below the target"
    )
    expect(strip(30, 50_075.2163, 50_075.2237)).toContain(
      "level with the target. The rest has to average below $50,075.22 to change the result."
    )
  })

  it("names no target while there is none", () => {
    expect(early(closeTs - 5 * MINUTE, null)).not.toContain("Up wins")
  })

  it("does not count down to a minute that has started", () => {
    const text = early(closeTs - MINUTE)
    expect(text).toContain("Waiting for readings")
    expect(text).not.toContain("Starts in")
  })

  it("says what could still change the result", () => {
    expect(strip(28, 50_104.31, 50_049.77)).toContain(
      "Average so far $50,104.31, above the target. The rest has to average below $50,049.77 to change the result."
    )
    expect(strip(51, 50_061.4, 50_153.54)).toContain("average above $50,153.54")
  })

  it("claims nothing is left to change once every reading is in", () => {
    const text = strip(60, 50_104.31, null)
    expect(text).toContain("60 of 60")
    expect(text).toContain("Average $50,104.31")
    expect(text).not.toContain("to change")
    // Two readings were lost, and the minute is over all the same.
    expect(strip(58, 50_104.31, null)).toContain("Average $50,104.31")
  })
})

describe("numbers that are missing", () => {
  it("are dashes, never zeros", () => {
    const empty = { model: null, blended: null, modelWeight: 0 }
    const text = words(
      <OddsCompare
        score={empty}
        quote={{ bid: null, ask: null }}
        question="Up?"
      />
    )
    expect(text).toMatch(/ktrader – Kalshi – Both combined –$/)
    expect(words(<StatTile label="Calls" value={null} />)).toBe(
      "Calls – not known yet"
    )
  })

  it("draw no chart", () => {
    expect(words(<EquityChart points={[]} />)).toBe("")
    expect(words(<CalibrationChart bins={[]} />)).toBe("")
    expect(words(<LandingChart buckets={[]} price={null} />)).toBe("")
  })
})

describe("OddsCompare", () => {
  it("shows tenths of a cent where Kalshi trades in them", () => {
    const text = words(
      <OddsCompare
        score={{ model: 0.991, blended: 0.993, modelWeight: 0.6 }}
        quote={{ bid: 9950, ask: 9960 }}
        question="Up?"
      />
    )
    expect(text).toContain("Kalshi 99.5–99.6¢ Both combined 99.3%")
  })

  it("says how much our own odds count, and in which direction", () => {
    const said = (modelWeight: number) =>
      words(
        <OddsCompare
          score={{ model: 0.6, blended: 0.55, modelWeight }}
          quote={{ bid: 5000, ask: 5100 }}
          question="Up?"
        />
      )
    expect(said(0.3)).toContain("30% of the gap between the two counts")
    expect(said(-0.12)).toContain(
      "12% of the gap counts in the other direction"
    )
    expect(said(0)).toContain("do not count right now")
  })
})

describe("EquityChart", () => {
  const curve = (...cents: number[]) =>
    renderToStaticMarkup(
      <EquityChart
        points={cents.map((amount, i) => ({
          ts: OPEN + i * MINUTE,
          pnl: amount * 10_000,
        }))}
      />
    )
  /** What stands beside the plot, top to bottom, and below it. */
  const axes = (markup: string) => {
    const [, amounts = "", times = ""] =
      /[AP]M ((?:[+−]?\$[\d.,KM]+ )+)((?:\d+:\d\d [AP]M )+)Show/.exec(
        plainText(markup)
      ) ?? []
    return { amounts: amounts.trim().split(" "), times: times.trim() }
  }

  it("never labels two lines alike, however small the stakes", () => {
    for (const cents of [[35], [-20, 35], [120, -70], [250, -90], [990]]) {
      const { amounts } = axes(curve(...cents))
      expect(amounts.length).toBeGreaterThan(1)
      expect(new Set(amounts).size).toBe(amounts.length)
    }
    expect(axes(curve(-20, 35)).amounts).toContain("+$0.20")
    expect(axes(curve(-900, 4_000)).amounts).toContain("+$20")
  })

  it("keeps the labels of large amounts short", () => {
    const labels = (cents: number) => axes(curve(cents)).amounts.join(" ")
    expect(labels(-650_000)).toBe("−$6K −$4K −$2K $0")
    expect(labels(160_000)).toBe("$0 +$500 +$1K +$1.5K")
    expect(labels(12_000_000)).toBe("$0 +$50K +$100K")
  })

  it("has a scale while nothing is won or lost", () => {
    expect(axes(curve(0, 0)).amounts).toContain("+$0.50")
  })

  it("shows a single trade as one dot with one time", () => {
    const markup = curve(431)
    expect(plainText(markup)).toMatch(/^\+\$4\.31 /)
    expect(axes(markup).times).toBe("2:15 PM")
    expect(markup.split("ring-background").length - 1).toBe(1)
    expect(curve(431, 520)).not.toContain("ring-background")
  })

  it("names the year once a day could be meant twice", () => {
    const span = (days: number) =>
      words(
        <EquityChart
          points={[0, days].map((day) => ({
            ts: OPEN + day * 1440 * MINUTE,
            pnl: 0,
          }))}
        />
      )
    expect(span(30)).toMatch(/ Dec 9 Dec 24 Jan 8 Show/)
    expect(span(365)).toMatch(/ Dec 9, 2026 Jun 10, 2027 Dec 9, 2027 Show/)
  })
})

describe("LandingChart", () => {
  it("names the range Bitcoin is in, also at the open ends", () => {
    const buckets = [
      { from: null, to: 50_000, model: 0.2, market: 0.25 },
      { from: 50_000, to: 50_100, model: 0.5, market: 0.45 },
      { from: 50_100, to: null, model: 0.3, market: 0.3 },
    ]
    const at = (price: number) =>
      words(<LandingChart buckets={buckets} price={price} />)
    expect(at(50_000)).toMatch(/^\$50,000 to 50,100 Kalshi 45%, ktrader 50%/)
    expect(at(49_000)).toMatch(/^Below \$50,000/)
    expect(at(51_000)).toMatch(/^\$50,100 or more/)
  })

  it("names the ranges of a cheap coin with the decimals that it settles on", () => {
    // Rungs half a cent apart. Kalshi stores "$2.12 or above" as above 2.1199.
    const buckets = [
      { from: null, to: 2.1199, model: 0.2, market: 0.25 },
      { from: 2.1199, to: 2.1249, model: 0.5, market: 0.45 },
      { from: 2.1249, to: null, model: 0.3, market: 0.3 },
    ]
    const at = (price: number, decimals?: number) =>
      words(
        <LandingChart buckets={buckets} price={price} decimals={decimals} />
      )
    expect(at(2.12, 4)).toMatch(/^\$2\.12 to 2\.1249 Kalshi 45%, ktrader 50%/)
    expect(at(2.1, 4)).toMatch(/^Below \$2\.12 /)
    expect(at(2.2, 4)).toMatch(/^\$2\.1249 or more/)
    // The table for screen readers says the same.
    expect(at(2.12, 4)).toContain("$2.12 to 2.1249 45% 50%")
    // With two decimals both ends of a range would get one name.
    expect(at(2.12)).toMatch(/^\$2\.12 to 2\.12 /)
  })

  describe("along the bottom", () => {
    const chart = (from: number, step: number, levels: number, model = true) =>
      words(
        <LandingChart
          price={null}
          buckets={Array.from({ length: levels + 1 }, (_, i) => ({
            from: i === 0 ? null : from + (i - 1) * step,
            to: i === levels ? null : from + i * step,
            model: model ? 0.1 : null,
            market: model ? null : 0.1,
          }))}
        />
      )
    /** The labels come right after the shares and before the legend. */
    const labels = (text: string) =>
      /% ((?:\$[\d,]+ )+)(?:ktrader|Kalshi)/.exec(text)?.[1]?.trim()

    it("has a few round prices, whatever the number of levels", () => {
      expect(labels(chart(49_900, 100, 25))).toBe("$50,000 $51,000 $52,000")
      expect(labels(chart(49_700, 100, 8))).toBe(
        "$49,800 $50,000 $50,200 $50,400"
      )
      expect(labels(chart(49_900, 100, 5))).toBe("$49,900 $50,100 $50,300")
      expect(labels(chart(61_250, 250, 9))).toBe(
        "$61,500 $62,000 $62,500 $63,000"
      )
      expect(labels(chart(50_000, 100, 1))).toBe("$50,000")
    })

    it("explains only what is drawn", () => {
      const legend = (text: string) =>
        /\$[\d,]+ ((?:Kalshi|ktrader|, where Bitcoin is now| )+) Show/.exec(
          text
        )?.[1]
      expect(legend(chart(49_900, 100, 25))).toBe("ktrader")
      expect(legend(chart(49_900, 100, 25, false))).toBe("Kalshi")
    })
  })
})

describe("flow", () => {
  const order: ParentOrder = {
    id: "1",
    ticker: "SAMPLE",
    ts: OPEN,
    taker: "no",
    qty: 1_200_000,
    avgPrice: 4950,
    worstPrice: 4900,
    cost: 6_060_000_000,
    effective: 6_060_000_000,
    tier: "mega",
    prints: 9,
    levels: 3,
    sweep: true,
    tail: false,
    direction: -1,
    msToClose: 5 * MINUTE,
  }

  it("shows what a buyer of NO paid, not the YES price", () => {
    const text = words(<TradeTape orders={[order]} />)
    expect(text).toContain("NO")
    expect(text).toContain("12,000 50.5¢ $6.06K")
  })

  it("says both sides of every size in words", () => {
    const none = { yes: 0, no: 0, orders: 0 }
    const text = words(
      <SizeSplit
        flow={{
          tiers: {
            mega: { yes: 6_000_000_000, no: 0, orders: 1 },
            whale: none,
            mid: none,
            retail: { yes: 400_000_000, no: 1_300_000_000, orders: 212 },
          },
        }}
      />
    )
    expect(text).toContain("$6.00K on YES, $0 on NO, from 1 order +$6.00K")
    expect(text).toContain("$400 on YES, $1.30K on NO, from 212 orders −$900")
  })
})

describe("states", () => {
  it.each(Object.keys(FEED_WORDS) as FeedState[])(
    "a feed that is %s says so in a word",
    (state) => {
      const feed = { label: "Kalshi", state, delayMs: 7, note: null }
      expect(words(<FeedBadge feed={feed} />)).toContain(
        `Kalshi ${FEED_WORDS[state]}`
      )
    }
  )

  it("lists what is switched off, and nothing when all is set", () => {
    const missing = (id: string) => ({
      id,
      title: id,
      adds: "Adds something.",
      variables: ["SOME_KEY"],
    })
    expect(words(<SetupNotice missing={[]} />)).toBe("")
    expect(words(<SetupNotice missing={[missing("a")]} />)).toMatch(
      /^One thing is switched off/
    )
    const five = ["a", "b", "c", "d", "e"].map(missing)
    expect(words(<SetupNotice missing={five} />)).toMatch(
      /^5 things are switched off/
    )
  })

  it("explains every kind of reason", () => {
    expect(words(<ReasonText about="wait" reason="closing" />)).toContain(
      "Too close to the end"
    )
    expect(words(<ReasonText about="stop" reason="stale_data" />)).toContain(
      "Prices stopped arriving"
    )
    expect(words(<ReasonText about="backtest" reason="loses" />)).toContain(
      "Loses money"
    )
  })
})
