import { ruleWith } from "@ktrader/core/sim/testing"
import { expect, it } from "vitest"

import {
  publishSample,
  SAMPLE_DATASET,
  sampleDays,
} from "../../lib/backtest/testing"
import { NOW, OWNER, testTools } from "../testing/tools"

import { type Asker, invoke } from "./invoke"

const DAY = 24 * 3_600_000
/** One that half the Kelly stake buys, so that there is an account to score. */
const RULE = ruleWith({ entry: { kind: "edge", minEdge: 0, odds: "model" } })
const SCORED = {
  outOf: 100,
  kProfitScore: expect.any(Number) as number,
  kSafetyScore: expect.any(Number) as number,
}

it("replays a rule on the server and says what it made of the money", async () => {
  const tools = testTools()
  const today = Math.floor(NOW / DAY) * DAY
  await publishSample(
    tools.store,
    sampleDays({
      firstDay: today - 40 * DAY,
      days: 40,
      perDay: 24,
      withOdds: true,
    }),
    today
  )
  const asker: Asker = { viewer: OWNER, tools, via: "cli", conversation: null }
  const run = async (input: object) => {
    const answer = await invoke(
      "backtest_run",
      { dataset: SAMPLE_DATASET, rule: RULE, ...input },
      asker
    )
    if (!answer.ok) throw new Error(answer.refusal.error)
    return answer.value
  }
  expect(await run({ checks: true })).toMatchObject({
    kind: "done",
    value: {
      isSaved: true,
      whyFewerDaysWereTested: null,
      account: { startDollars: 100, kScores: SCORED },
      checks: { summary: expect.stringMatching(/checks/) as string },
    },
  })
  expect(
    await run({
      account: {
        startDollars: 250,
        sizing: { kind: "dollars", dollars: 5 },
      },
    })
  ).toMatchObject({
    value: {
      account: {
        startDollars: 250,
        size: expect.stringMatching(/\$5/) as string,
      },
      checks: null,
    },
  })

  const setup = await invoke("backtest_setup", {}, asker)
  expect(setup).toMatchObject({
    value: {
      value: {
        datasets: [
          {
            runsThatCount: 2,
            newestRuns: [
              { end: { account: { startDollars: 250 } } },
              // The pages read the scores from what is saved.
              { end: { account: { startDollars: 100, kScores: SCORED } } },
            ],
          },
        ],
      },
    },
  })
})

it("says that a rule with nightly numbers has no day to be tested on yet", async () => {
  const tools = testTools()
  const today = Math.floor(NOW / DAY) * DAY
  await publishSample(
    tools.store,
    sampleDays({
      firstDay: today - 3 * DAY,
      days: 3,
      perDay: 24,
      withOdds: true,
    }),
    today
  )
  const rule = ruleWith({
    entry: { kind: "edge", minEdge: 0, odds: "model", numbers: "nightly" },
  })
  expect(
    await invoke(
      "backtest_run",
      { dataset: SAMPLE_DATASET, rule },
      { viewer: OWNER, tools, via: "cli", conversation: null }
    )
  ).toMatchObject({
    refusal: {
      error: expect.stringContaining(
        "none of these days has them yet"
      ) as string,
    },
  })
})
