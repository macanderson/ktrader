import { type BotPlan, planFor } from "@ktrader/core"
import { PAPER_RUN_PLAN } from "@ktrader/core/go-live/paper-run"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { ScoresHere } from "@/app/bot/plan-editor"
import { scoreBook } from "@/app/strategies/picked"

import { PickedStrategies, TradesNow } from "./confirm"

const { rule } = findVersion("learned-odds@12")!
const account = { kScores: { profit: 84, safety: 20 } }
const book = scoreBook([
  {
    ...{ rule, backtested: null },
    nightly: [{ series: "KXBTC15M", line: { ts: 1, account } }],
  } as unknown as Parameters<typeof scoreBook>[0] extends Iterable<infer T>
    ? T
    : never,
])
const drawn = (scores: Parameters<typeof PickedStrategies>[0]["scores"]) =>
  renderToStaticMarkup(
    <PickedStrategies plan={planFor(rule)} scores={scores} />
  )
const text = (html: string): string =>
  html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ")

it("prints both scores beside the strategy, each in its colour and with a word for it", () => {
  const html = drawn(book)
  expect(text(html)).toMatch(
    /Crypto Bitcoin, 15-minute up or down Learned odds 12.* 84 out of 100, Good 20 out of 100, Bad/
  )
  expect(html).toMatch(/text-up[^>]*>84/)
  expect(html).toMatch(/text-down[^>]*>20/)
})

it("says when there are no scores, and when they were not read yet", () => {
  // Some versions never get any, so it promises none.
  expect(text(drawn({}))).toMatch(/No scores(?! yet)/)
  expect(text(drawn(null))).toContain("Not read yet")
})

it("says the same while a strategy is chosen", () => {
  const chosen = (scores: Parameters<typeof ScoresHere>[0]["scores"]) =>
    text(
      renderToStaticMarkup(
        <ScoresHere rule={rule} series="KXBTC15M" scores={scores} />
      )
    )
  expect(chosen(book)).toContain("84 out of 100")
  expect(chosen({})).toMatch(/No scores(?! yet)/)
  expect(chosen(null)).toContain("Scores not read yet")
})

const now = (plan: Parameters<typeof TradesNow>[0]["plan"], bot?: string) =>
  text(renderToStaticMarkup(<TradesNow plan={plan} bot={bot} />))

it("says what the bot trades now once a change was refused for it", () => {
  expect(now(planFor(rule))).toMatch(
    /What the bot trades now Bitcoin, 15-minute up or down: Learned odds 12.*, 100% of the stake/
  )
  expect(now(null)).toContain("Nothing is assigned to it.")
  expect(now(null, "the real-money bot")).toContain(
    "What the real-money bot trades now"
  )
  expect(now(PAPER_RUN_PLAN)).toContain("It is on the paper run.")
  expect(now(planFor(PAPER_RUN_PLAN.rule))).not.toContain("paper run")
})

it("reads differently for two plans that differ only in a share or in whether it grows", () => {
  const words = (share: number, grows?: true) => {
    const markets = [{ series: "KXBTC15M", share, ...(grows && { grows }) }]
    const plan: BotPlan = {
      kind: "set",
      legs: [{ id: "btc", rule, markets }],
    }
    const asked = text(
      renderToStaticMarkup(<PickedStrategies plan={plan} scores={null} />)
    )
    return [now(plan), asked] as const
  }
  const half = words(0.5)
  const others = [words(0.5, true), words(0.126), words(0.13), words(0.1255)]
  for (const at of [0, 1] as const) {
    expect(half[at]).toContain("50% of the stake")
    expect(half[at]).not.toContain("to start")
    expect(others.map((one) => one[at])).toEqual([
      expect.stringContaining("50% of the stake to start"),
      expect.stringContaining("12.6% of the stake"),
      expect.stringContaining("13% of the stake"),
      expect.stringContaining("12.55% of the stake"),
    ])
  }
})
