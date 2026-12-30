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

it("replays a rule on the server and says what it made of the money", async () => {
  const tools = testTools()
  const today = Math.floor(NOW / DAY) * DAY
  await publishSample(
    tools.store,
    sampleDays({
      firstDay: today - 10 * DAY,
      days: 10,
      perDay: 24,
      withOdds: true,
    }),
    today
  )
  const asker: Asker = { viewer: OWNER, tools, via: "cli", conversation: null }
  const run = async (input: object) => {
    const answer = await invoke(
      "backtest_run",
      { dataset: SAMPLE_DATASET, rule: ruleWith(), ...input },
      asker
    )
    if (!answer.ok) throw new Error(answer.refusal.error)
    return answer.value
  }
  expect(await run({ checks: true })).toMatchObject({
    kind: "done",
    value: {
      isSaved: true,
      account: { startDollars: 100 },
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
              { end: { account: { startDollars: 100 } } },
            ],
          },
        ],
      },
    },
  })
})
