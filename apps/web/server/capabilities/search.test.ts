/**
 * `search_read` and `search_set` as an agent gets them: what stands before anything was
 * told, a change that is refused, turning it on, and the way from a survivor to a paper bot.
 */
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase } from "@ktrader/db/testing/database"
import type { Lane, SearchPlan } from "@ktrader/core/search/plan"
import {
  HOLD,
  type SearchRule,
  searchRuleWords,
} from "@ktrader/core/search/rule"
import { TIERS_VERSION } from "@ktrader/core/search/tiers"
import {
  FIRST_STATE,
  type SearchProof,
  stateDocument,
  type Survivor,
} from "@ktrader/live/search/records"
import type { SearchSummary } from "@ktrader/live/search/summary"
import { beforeEach, expect, it } from "vitest"

import { OWNER, type TestTools, testTools } from "../testing/tools"

import { type Asker, invoke } from "./invoke"

const now = { kind: "now" as const }
const lane: Lane = {
  ...{ id: "a", words: "Prices.", base: [], depth: 1, triples: 0 },
  axes: [{ variable: "price@1", lookback: 0, transform: now }],
  ...{ ways: [], waysFor: 1, perRound: 10 },
}
const plan: SearchPlan = {
  ...{ id: "made-up", version: 1, seed: 1, dataset: "btc-15m" },
  search: { from: Date.UTC(2026, 3, 1), to: Date.UTC(2026, 7, 1) },
  check: { from: Date.UTC(2026, 7, 1), to: Date.UTC(2026, 9, 1) },
  ...{ quantiles: [0.5], lanes: [lane], known: [] },
}
const proof: SearchProof = {
  ...{ tiers: TIERS_VERSION, plan: "made-up@1" },
  ...{ parityRules: 20, parityOff: 0, emptyRounds: 100, emptyPassed: 1 },
  ...{ plantedRounds: 10, plantedFound: 5 },
}
const rule: SearchRule = {
  form: 1,
  when: [
    {
      ...{ variable: "edge@1", lookback: 0, transform: now },
      ...{ comparison: "at_least", threshold: 2 },
    },
    {
      variable: "price@1",
      lookback: 0,
      transform: now,
      comparison: "at_least",
      threshold: 88,
    },
    {
      variable: "minutes-left@1",
      lookback: 0,
      transform: now,
      comparison: "at_most",
      threshold: 5,
    },
  ],
  ...{ order: { kind: "take" }, exit: HOLD, most: 1 },
}
const survivor = (candidate: number | null): Survivor => ({
  ...{ hash: "00000000000001", rule, dataset: "btc-15m", round: 1, ts: 5 },
  words: searchRuleWords(rule),
  check: { plain: { net: 90, t: 2, trades: 300 }, pairs: [] } as never,
  ...{ candidate, candidateTs: candidate, waitsFor: null },
})

let tools: TestTools
let asker: Asker
beforeEach(() => {
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
})
const ask = async (
  name: "search_read" | "search_set" | "rule_commit" | "bot_create",
  input: object = {}
): Promise<unknown> => {
  const answer = await invoke(name, input, asker)
  if (!answer.ok) throw new Error(JSON.stringify(answer))
  return answer.value.value
}
type Told = Omit<SearchSummary, "survivors"> & {
  survivors: {
    toCarryOut: { capability: "rule_commit"; input: object } | null
  }[]
}
const read = async (): Promise<Told> => (await ask("search_read")) as Told
const why = { reason: "A test.", expected: "Nothing." }

it("is off at first, and is turned on only with a plan and its proof", async () => {
  expect(await read()).toMatchObject({ isOn: false, changed: null, plan: null })
  await expect(ask("search_set", { ...why, isOn: true })).rejects.toThrow(
    "It has no plan."
  )
  const text = JSON.stringify(plan)
  await expect(
    ask("search_set", { ...why, isOn: true, plan: text })
  ).rejects.toThrow("Nobody has shown")
  await expect(ask("search_set", { ...why, plan: "{{" })).rejects.toThrow(
    "cannot be read"
  )
  await ask("search_set", { ...why, isOn: true, plan: text, proof })
  expect(await read()).toMatchObject({
    ...{ isOn: true, problem: null, plan: "made-up@1", why: "A test." },
  })
  await ask("search_set", { ...why, isOn: false })
  expect(await read()).toMatchObject({ isOn: false, plan: "made-up@1" })
})

it("gives a survivor its way to a paper bot once it is a candidate, and starts none itself", async () => {
  const database = await openTestDatabase()
  await ensureSchema(database.db)
  tools = testTools(OWNER, () => Promise.resolve(database.db))
  asker = { ...asker, tools }
  const keep = (candidate: number | null) =>
    stateDocument.save(tools.store, {
      ...FIRST_STATE,
      survivors: [survivor(candidate)],
    })
  await keep(null)
  expect((await read()).survivors[0]?.toCarryOut).toBeNull()
  await keep(3)
  const call = (await read()).survivors[0]?.toCarryOut
  if (!call) throw new Error("It has no way to a paper bot.")
  const saved = JSON.stringify(await ask(call.capability, call.input))
  const id = /Its id is ([^ ".]+)\./.exec(saved)?.[1] ?? ""
  const made = await ask("bot_create", {
    ...why,
    ...{ name: "Search 1", money: "paper" },
    strategies: [
      { strategy: `saved:${id}`, markets: [{ series: "KXBTC15M" }] },
    ],
  })
  expect(JSON.stringify(made)).toMatch(/started it/)
  await database.close()
})
