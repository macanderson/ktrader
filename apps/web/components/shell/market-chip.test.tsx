import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { openMarkets } from "@/app/coins/open-markets"
import { sampleCoins } from "@/app/coins/samples"

import { Elsewhere } from "./call-and-totals"
import { ChipCall, OpenMarkets } from "./market-chip"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))
vi.mock("@ktrader/ui/components/popover", () => ({
  PopoverTitle: "h2",
}))

const NOW = Date.UTC(2027, 0, 5, 15, 4)
/** What is on the page, with one space for every tag. */
const wordsOf = (page: React.ReactNode): string =>
  renderToStaticMarkup(page)
    .replaceAll(/<[^>]*>/g, " ")
    .replaceAll(/\s+/g, " ")
    .trim()

const read = (
  now: number,
  change?: Partial<Parameters<typeof openMarkets>[0]>
) =>
  openMarkets({
    ...{ now, desk: null, coins: sampleCoins(now) },
    ...{ isOld: false, isPractice: false },
    ...change,
  })

describe("the chip of Bitcoin's 15-minute contract", () => {
  const say = (groups: ReturnType<typeof read> | null) =>
    wordsOf(<ChipCall groups={groups} />)

  it("names the predicted side in words, its chance and what it costs", () => {
    expect(say(read(NOW))).toBe("ktrader predicts UP 64% at 63¢")
    const down = sampleCoins(NOW).map((coin) => ({ ...coin, up: 0.2 }))
    expect(say(read(NOW, { coins: down }))).toBe(
      "ktrader predicts DOWN 80% at 39¢"
    )
  })

  it("says it when the chance is Kalshi's price", () => {
    const coins = sampleCoins(NOW).map((coin) => ({
      ...coin,
      by: "kalshi" as const,
    }))
    expect(say(read(NOW, { coins }))).toBe("By Kalshi’s price UP 64% at 63¢")
  })

  it("tells loading, no odds, no offer, no price and closed apart", () => {
    const first = (change: object) => ({
      coins: sampleCoins(NOW).map((coin) => ({ ...coin, ...change })),
    })
    expect(say(null)).toBe("Loading")
    expect(say(read(NOW, { coins: null }))).toBe("Loading")
    expect(say(read(NOW, first({ up: null })))).toBe("UP at 63¢")
    expect(say(read(NOW, first({ ask: null })))).toContain("no offer")
    expect(say(read(NOW, { isOld: true }))).toBe("no price")
    expect(say([])).toBe("Closed now")
  })
})

describe("the list of open markets", () => {
  let page: string
  beforeEach(() => {
    page = renderToStaticMarkup(
      <OpenMarkets groups={read(NOW)} now={NOW} onLeave={() => undefined} />
    )
  })

  it("has the time left, the prediction, both prices and the page of each", () => {
    const words = wordsOf(<div dangerouslySetInnerHTML={{ __html: page }} />)
    expect(words).toContain("15-minute up or down 11:00")
    expect(words).toContain("Hourly levels 56:00")
    expect(words).toContain(
      "Ethereum $1,500.00 ktrader predicts DOWN 62% UP 44¢ · DOWN 58¢"
    )
    expect(words).toContain("Solana $61.00 No prediction UP 52¢ · DOWN 50¢")
    expect(words).toContain("XRP $1.0500 ktrader predicts UP 91.0% No offer")
    expect(words).toContain("Dogecoin $0.1000 No prediction No price now")
    for (const path of ["btc-updown-15", "eth-updown-15", "btc-above-60"])
      expect(page).toContain(`href="/markets/${path}"`)
  })

  it("says when the next one opens while none is open", () => {
    expect(
      wordsOf(<OpenMarkets groups={[]} now={NOW} onLeave={() => undefined} />)
    ).toContain("No market is open. The next one opens in 11:00")
  })
})

describe("the part of an account that the bot cannot use yet", () => {
  const account = { total: 412_380_000, ts: NOW, isOld: false }
  const say = (elsewhere: number) =>
    wordsOf(<Elsewhere name="Real" account={{ ...account, elsewhere }} />)

  it("is named with the whole, and only when there is one", () => {
    expect(say(300_000_000)).toBe(
      "$412.38 in all. $300.00 of it is on another of Kalshi’s exchanges, where the bot can’t use it yet."
    )
    expect(say(9_999)).toBe("")
    expect(say(0)).toBe("")
  })
})
