/** `watch_read` as the agent, MCP, the command line and HTTP get it. */
import { gapSignStandings } from "@ktrader/live/gap-sign-standing"
import type { WatchStanding } from "@ktrader/live/gap-sign-standing"
import { gapSignsDocument, LINES_KEPT } from "@ktrader/live/gap-signs"
import type { GapSignsRecord } from "@ktrader/live/gap-signs"
import { planOf, signAfter, steady } from "@ktrader/live/testing/gap-days"
import { beforeEach, expect, it } from "vitest"

import { OWNER, type TestTools, testTools } from "../testing/tools"

import { type Asker, forModel, invoke } from "./invoke"
import { WITHOUT_ASKING } from "./may-call"

/** Two made-up signs under the names of real ones: one that fills and one that watches. */
const RECORD: GapSignsRecord = {
  signs: {
    "eth-15m": signAfter(planOf("eth-15m", 20), steady(9)),
    "sol-15m": signAfter(planOf("sol-15m"), steady(LINES_KEPT + 3)),
  },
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
    signs: gapSignStandings(RECORD, 7),
    problems: [],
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
    signs: gapSignStandings(RECORD, 0),
    problems: [],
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
    signs: gapSignStandings(null, 7),
    problems: [],
  })
  await tools.store.write("watch/gap-signs.json", "{")
  const { signs, problems } = await read({})
  expect(problems).toHaveLength(1)
  expect(problems[0]).toMatch(/could not be read/)
  expect(signs).toEqual(gapSignStandings(null, 7))
})

it("is for an account that may read the journal, and needs no asking", async () => {
  expect(WITHOUT_ASKING).toContain("watch_read")
  const member = { userId: "somebody", role: "member" } as const
  expect(
    await invoke("watch_read", {}, { ...asker, viewer: member })
  ).toMatchObject({
    ok: false,
    status: 403,
    refusal: { reason: "not_allowed" },
  })
})
