/** `watch_read` as the agent, MCP, the command line and HTTP get it. */
import { watchChoiceOf } from "@ktrader/core/watch/false-alarms"
import { startResultSign } from "@ktrader/core/watch/result-sign"
import { readSettings } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase } from "@ktrader/db/testing/database"
import { gapSignStandings } from "@ktrader/live/gap-sign-standing"
import type { WatchStanding } from "@ktrader/live/gap-sign-standing"
import {
  GAP_SIGNS,
  gapSignsDocument,
  LINES_KEPT,
} from "@ktrader/live/gap-signs"
import type { GapSignsRecord } from "@ktrader/live/gap-signs"
import {
  NO_RESULT_SIGNS,
  resultSignDocuments,
  streamKey,
} from "@ktrader/live/result-signs"
import type { SavedResultStream } from "@ktrader/live/result-signs"
import { signTests } from "@ktrader/live/sign-tests"
import { planOf, signAfter, steady } from "@ktrader/live/testing/gap-days"
import { onTrial, signTestsTold } from "@ktrader/live/trial-sign-standing"
import { beforeEach, expect, it } from "vitest"

import { OWNER, type TestTools, testTools } from "../testing/tools"
import { invokeWithWhy as invoke } from "../testing/invoke"

import { type Asker, forModel } from "./invoke"

/** Two made-up signs under the names of real ones: one that fills and one that watches. */
const RECORD: GapSignsRecord = {
  signs: {
    "eth-15m": signAfter(planOf("eth-15m", 20), steady(9)),
    "sol-15m": signAfter(planOf("sol-15m"), steady(LINES_KEPT + 3)),
  },
}

/** What a watch tells of the tests of its signs when none has rung. */
const NO_ALARMS = signTestsTold(
  signTests(
    {
      ...{ gaps: null, falls: null, signals: null, verdicts: [] },
      failed: {},
      streams: { results: null, odds: null },
    },
    0
  )
)

/** What it answers beside the gap signs while no bot has traded a round. */
const NO_ROUNDS = {
  falseAlarmsAYear: 1,
  dividedAmong: { gapSigns: 4, resultSigns: 0 },
  resultSigns: [],
  onTrial: onTrial(null, null, GAP_SIGNS, 8),
  tests: NO_ALARMS,
  problems: [],
}

let tools: TestTools
let asker: Asker
beforeEach(() => {
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
})

const asked = async (input: object) => {
  const answer = await invoke("watch_read", input, asker)
  if (!answer.ok || answer.value.kind !== "done")
    throw new Error(JSON.stringify(answer))
  return answer.value
}

/** What the reader answered. `invoke` gives every answer as `unknown`. */
const read = async (input: object): Promise<WatchStanding> =>
  (await asked(input)).value as WatchStanding

it("tells how every sign of the watch stands, with a week of its days", async () => {
  await gapSignsDocument.save(tools.store, RECORD)
  const outcome = await asked({})
  expect(outcome.value).toEqual({
    ...NO_ROUNDS,
    signs: gapSignStandings(RECORD, 7),
  })
  const { signs } = await read({})
  expect(
    signs.map(({ series, stage, days }) => [series, stage, days.length])
  ).toEqual([
    ["btc-15m", "not_begun", 0],
    ["eth-15m", "filling", 7],
    ["sol-15m", "watching", 7],
    ["xrp-15m", "filling", 0],
  ])
  expect(forModel("watch_read", outcome)).not.toMatch(/undefined|NaN/)
})

it("tells as many days as are asked for, and no more than the watch keeps", async () => {
  await gapSignsDocument.save(tools.store, RECORD)
  expect(await read({ days: 0 })).toEqual({
    ...NO_ROUNDS,
    signs: gapSignStandings(RECORD, 0),
  })
  const all = await read({ days: LINES_KEPT })
  expect(all.signs.map(({ days }) => days.length)).toEqual([
    0,
    9,
    LINES_KEPT,
    0,
  ])
  // The registry cannot read the number from `packages/live`, so this holds the two together.
  expect(
    await invoke("watch_read", { days: LINES_KEPT + 1 }, asker)
  ).toMatchObject({ ok: false, refusal: { reason: "bad_input" } })
})

it("answers before the first day is in, and says so when the saved signs cannot be read", async () => {
  expect(await read({})).toEqual({
    ...NO_ROUNDS,
    signs: gapSignStandings(null, 7),
  })
  await tools.store.write("watch/gap-signs.json", "{")
  const { signs, problems } = await read({})
  expect(problems).toHaveLength(1)
  expect(problems[0]).toMatch(/could not be read/)
  expect(signs).toEqual(gapSignStandings(null, 7))
})

it("tells the signs that read a bot, with as many of their rounds", async () => {
  const closed = Date.UTC(2027, 0, 4, 12)
  const stream: SavedResultStream = {
    side: "paper",
    series: "KXETH15M",
    hash: "a".repeat(64),
    version: null,
    has: true,
    seenTs: closed,
    state: { ...startResultSign(), lastTs: closed, counted: 9 },
    rounds: Array.from({ length: 9 }, (_, i) => ({
      ts: closed - (8 - i) * 900_000,
      share: 0,
      counted: true,
      measure: null,
    })),
    rang: [],
    doubted: [],
    runs: ["run-1"],
  }
  await resultSignDocuments.odds.save(tools.store, {
    ...NO_RESULT_SIGNS,
    streams: { [streamKey(stream)]: stream },
  })
  const { resultSigns } = await read({ days: 3 })
  expect(resultSigns).toMatchObject([
    { sign: "odds", bot: "paper", series: "KXETH15M", roundsCounted: 9 },
  ])
  expect(resultSigns[0]?.rounds).toHaveLength(3)
})

it("goes by the number of false alarms that settings_save writes", async () => {
  const test = await openTestDatabase()
  try {
    await ensureSchema(test.db)
    asker.tools = { ...tools, openDb: () => Promise.resolve(test.db) }
    const answer = await invoke(
      "settings_save",
      { falseAlarms: "monthly", mailWhenInDoubt: true },
      asker
    )
    expect(answer).toMatchObject({ ok: true, value: { kind: "done" } })
    expect(watchChoiceOf(await readSettings(test.db, OWNER))).toEqual({
      falseAlarmsAYear: 12,
      tellsDoubt: true,
    })
    // At once, although no bot has traded and the watch job has not run since.
    const { falseAlarmsAYear, signs } = await read({})
    expect(falseAlarmsAYear).toBe(12)
    expect(signs[0]?.falseAlarmOnceInDays).toBeLessThan(
      gapSignStandings(null, 0)[0]?.falseAlarmOnceInDays ?? 0
    )
  } finally {
    await test.close()
  }
})

it("is for an account that may read the journal", async () => {
  const member = {
    userId: "somebody",
    role: "member",
    accountId: "someones",
  } as const
  expect(
    await invoke("watch_read", {}, { ...asker, viewer: member })
  ).toMatchObject({
    ok: false,
    status: 403,
    refusal: { reason: "not_allowed" },
  })
})
