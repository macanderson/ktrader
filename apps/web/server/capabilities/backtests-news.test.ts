/** That `backtest_run` stays out around scheduled news on the days that know theirs, as the bot did. */
import type { KnownEvent } from "@ktrader/core"
import { ruleWith } from "@ktrader/core/sim/testing"
import { loadDataset, publishDataset } from "@ktrader/db"
import { expect, it } from "vitest"

import {
  publishSample,
  SAMPLE_DATASET,
  sampleDays,
} from "../../lib/backtest/testing"
import { NOW, OWNER, testTools } from "../testing/tools"

import { invoke } from "./invoke"

const DAY = 24 * 3_600_000

it("goes by the news of each day, and names the filter when a day does not know its own", async () => {
  const tools = testTools()
  const today = Math.floor(NOW / DAY) * DAY
  const firstDay = today - 3 * DAY
  await publishSample(
    tools.store,
    sampleDays({ firstDay, days: 3, perDay: 24, withOdds: true }),
    today
  )
  const saved = await loadDataset(tools.store, SAMPLE_DATASET)
  if (!saved) throw new Error("There is no data.")
  /** What the rule does when the second day has these events. The other two had none. */
  const runWith = async (events?: KnownEvent[]) => {
    await publishDataset(
      tools.store,
      saved.info,
      saved.shards.map((shard, at) => ({
        ...shard,
        events: at === 1 ? events : [],
      }))
    )
    const answer = await invoke(
      "backtest_run",
      {
        dataset: SAMPLE_DATASET,
        rule: ruleWith({ filters: { skipNews: true } }),
      },
      { viewer: OWNER, tools, via: "cli", conversation: null }
    )
    return answer.ok ? answer.value : answer.refusal
  }
  const second = firstDay + DAY
  /** News that kept the bot out for that whole day, from the moment on at which it was known. */
  const news = (knownFrom: number): KnownEvent => ({
    id: "test",
    quietFrom: second,
    quietTo: second + DAY,
    knownFrom,
  })
  const answerOf = (trades: number, ignoredInputs: string[] = []) => ({
    value: { days: 3, all: { trades }, ignoredInputs },
  })
  expect(await runWith([])).toMatchObject(answerOf(3 * 24))
  expect(await runWith([news(firstDay)])).toMatchObject(answerOf(2 * 24))
  expect(await runWith([news(second + DAY)])).toMatchObject(answerOf(3 * 24))
  expect(await runWith()).toMatchObject(answerOf(3 * 24, ["skipNews"]))
})
