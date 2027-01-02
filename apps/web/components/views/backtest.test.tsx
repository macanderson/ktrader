import type { BacktestResult } from "@ktrader/core"
import { triesBar } from "@ktrader/core/tries"
import { became, eachDollars, signedEachDollars } from "@ktrader/ui/lib/format"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { quietBacktest, sampleBacktest } from "@/app/kit/samples"
import { endsWords } from "@/components/strategy-results/projection-words"
import { breaksLines } from "@/lib/testing/breaks-lines"

import { type BacktestData, BacktestView, type TriedRun } from "./backtest"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))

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
    // Without the scores, whose words stand above and say some of the same.
    const text = words({
      ...sampleBacktest,
      account: { ...account, kScores: undefined },
    })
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

  it("says beside the sum that sizes were left out, and nothing where there is no sum", () => {
    const shown = (result: BacktestResult) =>
      renderToStaticMarkup(
        <BacktestView
          data={{
            dataset: { title: "Sample contracts", from: 0, to: 86_400_000 },
            ...{ result, trials: [], sizesLeftOut: "The sum is too large." },
          }}
        />
      )
    expect(shown(sampleBacktest)).toContain("The sum is too large.")
    expect(shown({ ...sampleBacktest, account: undefined })).not.toContain(
      "The sum is too large."
    )
  })

  it("shows both scores above the money", () => {
    const text = words(sampleBacktest)
    const money = text.indexOf("$212")
    // Between the name and the number stands what the icon beside the name opens.
    for (const [name, value] of [
      ["K Profit Score", "17 out of 100"],
      ["K Safety Score", "73 out of 100"],
    ] as const) {
      const at = text.indexOf(value)
      expect(text.slice(0, at)).toContain(name)
      expect(at).toBeGreaterThan(0)
      expect(at).toBeLessThan(money)
    }
  })

  it("shows no scores for a result from before them", () => {
    const text = words({
      ...sampleBacktest,
      account: { ...account, kScores: undefined },
    })
    expect(text).toContain("$100 became")
    expect(text).not.toContain("K Profit Score")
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
      "13 orders were left out, because the account did not have the money for a hundredth of a contract."
    )
  })

  it("says how the stakes followed the measured edge", () => {
    const reading = {
      share: 0.8,
      measured: 0.8,
      orders: 900,
      contracts: 9_000,
      expected: 90_000_000,
      made: 70_000_000,
    }
    const edge = { lowest: 0.62, reading }
    expect(
      words({ ...sampleBacktest, account: { ...account, edge } })
    ).toContain("The smallest was 62% of the full stake")
    expect(words(sampleBacktest)).not.toContain("measured edge")
  })

  it("says what became of the bids of a rule that bids first", () => {
    const { rule } = sampleBacktest
    const order = { kind: "take", maxSlippage: 10, bidFirst: 5 } as const
    const bids = { sent: 1_204, filled: 312, unseen: 0 }
    expect(
      words({ ...sampleBacktest, rule: { ...rule, order }, bids })
    ).toContain("312 of 1,204 bids filled.")
  })

  it("says which days it had, and which of them have no data, also when it never traded", () => {
    const data = {
      dataset: { title: "Sample contracts", from: 0, to: 1 },
      daysRead: ["2026-10-05", "2026-10-07"],
      missing: {
        events: 96,
        days: [{ day: "2026-10-06", events: 96, isEmpty: true }],
        uncountedDays: 0,
      },
      trials: [],
    }
    for (const result of [sampleBacktest, quietBacktest])
      expect(words(result, { data: { ...data, result } })).toContain(
        "It had 2 days of data, Oct 5 to Oct 7, 2026. 1 more day has no data: Oct 6, 2026."
      )
  })

  it("shows its days, the tries so far and what they ask of it as numbers", () => {
    const { all } = sampleBacktest
    const bar = triesBar(all, 12)
    if (bar.margin === null) throw new Error("the sample has one day")
    const shown = (more: Partial<BacktestData>) =>
      words(sampleBacktest, {
        data: {
          dataset: { title: "Sample contracts", from: 0, to: 1 },
          ...{ result: sampleBacktest, trials: [], bar },
          daysRead: ["2026-10-05", "2026-10-08"],
          missing: {
            events: 192,
            days: ["2026-10-06", "2026-10-07"].map((day) => ({
              ...{ day, events: 96, isEmpty: true },
            })),
            uncountedDays: 0,
          },
          ...more,
        },
      })
    const text = shown({})
    expect(text).toContain("Days of data 2 Oct 5 to Oct 8, 2026")
    expect(text).toMatch(/Days without data .* 2 Oct 6, 2026 and 1 more/)
    expect(text).toContain("Tries so far 12 On this data, with this one")
    expect(text).toContain(
      `${eachDollars(bar.margin)} To be more than luck. It made ${signedEachDollars(all.net)}`
    )
    // And in words behind the icon, once.
    expect(text.split("11 runs came before this one.")).toHaveLength(2)
    const whole = { events: 0, days: [], uncountedDays: 0 }
    expect(shown({ missing: whole })).toContain(
      "Days without data 0 Every day has some"
    )
    expect(shown({ missing: undefined })).toContain("Nobody counted them")
    const oneDay = { ...bar, margin: null, clears: false }
    expect(shown({ bar: oneDay })).toContain("One day cannot say")
  })

  it("says why a rule never traded", () => {
    expect(words(quietBacktest)).toContain("Its signal never came up")
    expect(words({ ...quietBacktest, unfilled: 1 })).toContain(
      "It left 1 order waiting, and nobody took one."
    )
    expect(words({ ...quietBacktest, missed: 7 })).toContain(
      "It sent 7 orders, and by the time they arrived the price had gone past the limit."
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

describe("the rules tried", () => {
  const { kScores } = account
  if (!kScores?.basis) throw new Error("the sample has no range")
  const { start } = account.settings
  const htmlOf = (scores: typeof kScores | undefined): string => {
    const { all: stats, verdict, rule } = sampleBacktest
    const run: TriedRun = {
      ...{ id: "one", ts: 0, rule, locked: false },
      outcome: {
        ...{ stats, verdict },
        account: { ...account, start, kScores: scores },
      },
    }
    return renderToStaticMarkup(
      <BacktestView data={null} controls="-" runs={{ list: [run], count: 1 }} />
    )
  }

  // `e2e/backtest.e2e.ts` measures the same row in a browser.
  it("say the range with its count on a line that can break, so that the name keeps its room", () => {
    const html = htmlOf(kScores)
    expect(endsWords(kScores)).toMatch(/ trades a month, as in /)
    expect(breaksLines(html, endsWords(kScores))).toBe(true)
    expect(breaksLines(html, became(start, account.end))).toBe(false)
  })

  it("do not say that a run at work has ended", () => {
    const { rule } = sampleBacktest
    const run = { id: "one", ts: 0, rule, locked: false, outcome: null }
    const html = renderToStaticMarkup(
      <BacktestView data={null} controls="-" runs={{ list: [run], count: 1 }} />
    )
    expect(html).toContain("No result so far")
  })

  it("open a result that the server has, unless another test is under way", () => {
    const { rule } = sampleBacktest
    const one = { ts: 0, rule, locked: false, outcome: null }
    const list: TriedRun[] = [
      { ...one, id: "there", onServer: true },
      { ...one, id: "here" },
    ]
    const buttons = (onOpen?: (() => void) | null) =>
      renderToStaticMarkup(
        <BacktestView
          data={null}
          controls="-"
          runs={{ list, count: 2 }}
          onOpen={onOpen}
        />
      ).match(/<button[^>]*aria-label="Open the result of [^>]*>/g) ?? []
    expect(buttons(() => undefined)).toHaveLength(1)
    expect(buttons(() => undefined)[0]).not.toContain("disabled=")
    expect(buttons(null)[0]).toContain("disabled=")
    expect(buttons()).toHaveLength(0)
  })

  it("say so when a run has no range", () => {
    expect(htmlOf(undefined)).toContain("No range")
  })
})
