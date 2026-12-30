import type { BacktestResult } from "@ktrader/core"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { quietBacktest, sampleBacktest } from "@/app/kit/samples"

import { BacktestView } from "./backtest"

/** The words of the page in the order they are read. */
const words = (result: BacktestResult, more = {}): string =>
  renderToStaticMarkup(
    <BacktestView
      data={{
        dataset: { title: "Sample contracts", from: 0, to: 88 * 86_400_000 },
        result,
        trials: [],
      }}
      {...more}
    />
  )
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")

const account = sampleBacktest.account
if (!account) throw new Error("the sample has no account")

describe("the result of a backtest", () => {
  it("leads with what the money became", () => {
    const text = words(sampleBacktest)
    const at = (part: string): number => {
      expect(text).toContain(part)
      return text.indexOf(part)
    }
    const order = [
      "Results of",
      "$100 became",
      "$212",
      "Profit",
      "Average month",
      "Deepest fall",
      "In 9 of 10 reshuffled histories",
      "What the account was worth",
      "Month by month",
      "On one contract",
    ].map(at)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it("has no plus-minus sign and no give or take", () => {
    for (const result of [sampleBacktest, quietBacktest]) {
      const text = words(result)
      expect(text).not.toContain("±")
      expect(text).not.toMatch(/give or take/i)
      expect(text).not.toContain("standard error")
    }
  })

  it("says what the account could not buy", () => {
    expect(words(sampleBacktest)).toContain(
      "13 trades were left out, because the account did not have the money for a hundredth of a contract."
    )
  })

  it("shows one contract when no money was given", () => {
    const text = words({ ...sampleBacktest, account: undefined })
    expect(text).toContain("Made on one contract, after fees")
    expect(text).toContain("Profit over time, after fees")
    expect(text).not.toContain("Month by month")
    expect(text).not.toContain("became")
  })

  it("says so when the sizes let the account trade nothing", () => {
    const text = words({
      ...sampleBacktest,
      account: { ...account, end: account.settings.start, trades: 0 },
    })
    expect(text).toContain("with these sizes the account never did")
    expect(text).not.toContain("Average month")
  })

  it("puts who trades it below the answer, and harder tests below the money", () => {
    const text = words(sampleBacktest, {
      trading: <p>Who trades it</p>,
      checks: <p>Harder tests</p>,
    })
    const order = [
      "$100 became",
      "Who trades it",
      "Month by month",
      "Harder tests",
      "On one contract",
    ].map((part) => text.indexOf(part))
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })
})
