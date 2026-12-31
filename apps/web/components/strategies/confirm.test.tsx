import { planFor } from "@ktrader/core"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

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

it("says when there are no scores, and when they are not there yet", () => {
  expect(text(drawn({}))).toContain("No scores yet")
  expect(text(drawn(null))).toContain("Not read yet")
})

it("says what the bot trades now once a change was refused for it", () => {
  const now = (plan: Parameters<typeof TradesNow>[0]["plan"]) =>
    text(renderToStaticMarkup(<TradesNow plan={plan} />))
  expect(now(planFor(rule))).toMatch(
    /What the bot trades now Bitcoin, 15-minute up or down: Learned odds 12.*, 100% of the stake/
  )
  expect(now(null)).toContain("Nothing is assigned to it.")
})
