/** `candidates_list` and `candidate_write` as the agent, MCP, the command line and HTTP get them. */
import { isChange } from "@ktrader/capabilities/registry"
import { defaultPlan, type Rule } from "@ktrader/core"
import { FAVORITES, FAVORITES_PAY_MORE } from "@ktrader/core/rules/favorites"
import { LEARNED_ODDS } from "@ktrader/core/rules/learned-odds"
import { bodyHash, versionOf } from "@ktrader/core/strategy/catalog"
import {
  candidateListDocument,
  readCandidateList,
} from "@ktrader/live/candidate-store"
import { seriesOfMarket } from "@ktrader/live/strategies"
import { beforeEach, expect, it } from "vitest"

import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { approve } from "./approve"
import { type Asker, forModel, invoke } from "./invoke"
import { WITHOUT_ASKING } from "./may-call"
import { plainRule } from "./plain"
import { readApprovals } from "./store"

const MINUTE = 60_000
const [ONE, OTHER] = seriesOfMarket("updown") as [string, string]

let tools: TestTools
let asker: Asker
beforeEach(() => {
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
})

const wish = (rule: Rule, more: object = {}) => ({
  rule,
  series: [ONE],
  claim: "The side that costs 70¢ or more wins more often than its price says.",
  ...more,
})

interface Listed {
  listed: number
  candidates: {
    place: number
    written: string
    by: string
    claim: string
    strategy: string | null
    rule: string | null
    ruleHash: string
    series: string[]
    lineCents: number
  }[]
  older: number | null
  problem: string | null
  replayedOn: Record<string, string[]>
  rounds: string
}

/** What the reader answered. `invoke` gives every answer as `unknown`. */
const list = async (input: object = {}): Promise<Listed> => {
  const answer = await invoke("candidates_list", input, asker)
  if (!answer.ok || answer.value.kind !== "done")
    throw new Error(JSON.stringify(answer))
  return answer.value.value as Listed
}

/**
 * Asks for a candidate and answers with the id of the request. Fails the test when it was refused.
 *
 * @param via The door. A second request through the same door in the same conversation takes the place of the first (`ask` in `@ktrader/capabilities/approval`).
 */
const ask = async (
  input: object,
  via: Asker["via"] = asker.via
): Promise<string> => {
  const answer = await invoke("candidate_write", input, { ...asker, via })
  if (!answer.ok || answer.value.kind !== "asked")
    throw new Error(JSON.stringify(answer))
  return answer.value.approval.id
}

/** What came of the owner's yes, as the card says it. */
const yesTo = async (id: string) => {
  const done = await approve(id, "button", asker)
  if (!done.ok) throw new Error(JSON.stringify(done))
  return done.value
}

it("lists nothing before the first candidate, and names where a rule can be replayed", async () => {
  expect(await list()).toEqual({
    listed: 0,
    candidates: [],
    older: null,
    problem: null,
    replayedOn: {
      updown: seriesOfMarket("updown"),
      above: seriesOfMarket("above"),
      range: [],
    },
    rounds: expect.stringMatching(/No candidate has rounds yet/) as string,
  })
})

it("only asks, and shows the owner everything that the entry will hold", async () => {
  const answer = await invoke(
    "candidate_write",
    wish(FAVORITES, { series: [OTHER, ONE], lineCents: 1.5 }),
    asker
  )
  if (!answer.ok || answer.value.kind !== "asked")
    throw new Error(JSON.stringify(answer))
  const { summary, details } = answer.value.approval

  expect(summary).toMatch(/can never be changed or taken out/)
  expect(
    Object.fromEntries(details.map((one) => [one.label, one.value]))
  ).toMatchObject({
    "Replayed on": [ONE, OTHER].sort().join(", "),
    "Has to make": "More than 1.5¢ a contract after fees, on average",
    Claim: wish(FAVORITES).claim,
  })
  expect(details.map(({ label }) => label)).toEqual([
    "Strategy",
    "Rule",
    "Hash of the rule, whatever its size",
    "Replayed on",
    "Has to make",
    "Claim",
  ])
  // Nothing is written down by asking.
  expect((await list()).listed).toBe(0)
  // A second one through the same door takes its place: one candidate waits at a time.
  await ask(wish(LEARNED_ODDS))
  expect(
    (await readApprovals(tools.store, OWNER)).map(({ state }) => state)
  ).toEqual(["replaced", "waiting"])
  expect(forModel("candidate_write", answer.value)).toMatch(
    /waiting for the owner/
  )
})

it("writes the entry down by the owner's yes, at the time of the yes", async () => {
  const id = await ask(wish(FAVORITES))
  tools.clock.now = NOW + 3 * MINUTE
  const card = await yesTo(id)

  expect(card).toMatchObject({
    state: "done",
    outcome:
      "Wrote the candidate down at place 1. Markets that open from now on count for it.",
  })
  const { entries, problem } = await readCandidateList(tools.store)
  expect(problem).toBeNull()
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({
    place: 1,
    ts: NOW + 3 * MINUTE,
    series: [ONE],
    line: 0,
    by: { kind: "person", id: OWNER.userId },
  })

  // A cent and a half is stored as a whole `Price`, never as a fraction of a dollar.
  await yesTo(await ask(wish(LEARNED_ODDS, { lineCents: 1.5 })))
  expect((await readCandidateList(tools.store)).entries[1]?.line).toBe(150)
})

it("lists the newest first, in plain words, a page at a time", async () => {
  for (const [i, rule] of [
    FAVORITES,
    FAVORITES_PAY_MORE,
    LEARNED_ODDS,
  ].entries()) {
    tools.clock.now = NOW + i * MINUTE
    await yesTo(await ask(wish(rule, { lineCents: i })))
  }
  const all = await list()

  expect(all.listed).toBe(3)
  expect(all.older).toBeNull()
  expect(all.candidates.map(({ place }) => place)).toEqual([3, 2, 1])
  expect(all.candidates[2]).toEqual({
    place: 1,
    written: new Date(NOW).toISOString(),
    by: "a signed-in person",
    claim: wish(FAVORITES).claim,
    strategy: `version:${versionOf(FAVORITES)?.id ?? ""}`,
    rule: plainRule(FAVORITES),
    ruleHash: bodyHash(FAVORITES),
    series: [ONE],
    lineCents: 0,
  })
  expect(all.candidates.map(({ lineCents }) => lineCents)).toEqual([2, 1, 0])
  expect(new Set(all.candidates.map(({ rule }) => rule)).size).toBe(3)

  const first = await list({ most: 2 })
  expect(first.candidates.map(({ place }) => place)).toEqual([3, 2])
  expect(first.older).toBe(2)
  const second = await list({ most: 2, before: first.older })
  expect(second.candidates.map(({ place }) => place)).toEqual([1])
  expect(second.older).toBeNull()

  const outcome = await invoke("candidates_list", {}, asker)
  if (!outcome.ok) throw new Error(JSON.stringify(outcome))
  expect(forModel("candidates_list", outcome.value)).not.toMatch(
    /undefined|NaN/
  )
})

it("names the catalog's version of a rule, whatever its size, and none for a rule of one's own", async () => {
  const larger: Rule = {
    ...LEARNED_ODDS,
    size: { kind: "contracts", contracts: 40 },
  }
  const own: Rule = {
    ...FAVORITES,
    entry: { kind: "edge", minEdge: 7, odds: "blended" },
  }
  expect(versionOf(own)).toBeNull()
  await yesTo(await ask(wish(larger)))
  tools.clock.now = NOW + MINUTE
  await yesTo(await ask(wish(own)))

  const [second, first] = (await list()).candidates
  expect(first).toMatchObject({
    strategy: `version:${versionOf(LEARNED_ODDS)?.id ?? ""}`,
    ruleHash: bodyHash(LEARNED_ODDS),
  })
  expect(first?.strategy).toMatch(/^version:\S+$/)
  expect(second).toMatchObject({ strategy: null, ruleHash: bodyHash(own) })
  expect(second?.rule).toBe(plainRule(own))
})

it("comes to an end page by page, also in a list that was changed by hand", async () => {
  for (const [i, rule] of [
    FAVORITES,
    FAVORITES_PAY_MORE,
    LEARNED_ODDS,
  ].entries()) {
    tools.clock.now = NOW + i * MINUTE
    await yesTo(await ask(wish(rule)))
  }
  // The second entry is gone, so the places are 1 and 3.
  const { value } = await candidateListDocument.load(tools.store)
  const entries = (value?.entries ?? []).filter(({ place }) => place !== 2)
  await tools.store.write("watch/candidates.json", JSON.stringify({ entries }))

  const places: number[] = []
  let before: number | null = null
  for (let pages = 0; pages < 5; pages++) {
    const page = await list({ most: 1, before })
    expect(page.problem).toMatch(/place/)
    places.push(...page.candidates.map(({ place }) => place))
    before = page.older
    if (before === null) break
  }
  expect(before).toBeNull()
  expect(places).toEqual([3, 1])
})

it("refuses before the owner is asked what could not be written down", async () => {
  await yesTo(await ask(wish(FAVORITES)))
  const cases: [object, number, string, RegExp][] = [
    [wish(FAVORITES), 409, "listed", /place 1\b/],
    [
      wish(LEARNED_ODDS, { series: ["no-such-series"] }),
      400,
      "bad_series",
      /no-such-series is not among them/,
    ],
    [
      { ...wish(LEARNED_ODDS), strategy: "saved:none" },
      400,
      "bad_request",
      /either strategy or rule/,
    ],
    [
      { series: [ONE], claim: "x", strategy: "saved:none" },
      404,
      "no_such_strategy",
      /no strategy/,
    ],
  ]
  for (const [input, status, reason, words] of cases) {
    const answer = await invoke("candidate_write", input, asker)
    expect(answer, reason).toMatchObject({
      ok: false,
      status,
      refusal: { reason },
    })
    expect(!answer.ok && answer.refusal.error, reason).toMatch(words)
  }
  // Only the first one was ever asked.
  expect(await readApprovals(tools.store, OWNER)).toHaveLength(1)

  for (const input of [
    { ...wish(LEARNED_ODDS), claim: " " },
    { ...wish(LEARNED_ODDS), series: [] },
    { ...wish(LEARNED_ODDS), lineCents: 100 },
    // Finer than a `Price` can hold: a hundredth of a cent is its step.
    { ...wish(LEARNED_ODDS), lineCents: 1.005 },
    { ...wish(LEARNED_ODDS), lineCents: -1 },
  ])
    expect(await invoke("candidate_write", input, asker)).toMatchObject({
      ok: false,
      status: 400,
      refusal: { reason: "bad_input" },
    })
})

it("lets two requests that wait both be answered with yes, in any order", async () => {
  const first = await ask(wish(FAVORITES))
  const second = await ask(wish(LEARNED_ODDS), "cli")

  expect(await yesTo(second)).toMatchObject({
    state: "done",
    outcome: expect.stringMatching(/place 1\b/) as string,
  })
  expect(await yesTo(first)).toMatchObject({
    state: "done",
    outcome: expect.stringMatching(/place 2\b/) as string,
  })
})

it("writes nothing when the rule was written down while its request waited", async () => {
  const first = await ask(wish(FAVORITES))
  const same = await ask(
    wish(FAVORITES, { claim: "It wins more often." }),
    "cli"
  )
  await yesTo(first)

  expect(await yesTo(same)).toMatchObject({
    state: "failed",
    outcome: expect.stringMatching(/written down already.*place 1\b/) as string,
  })
  expect((await list()).listed).toBe(1)
})

it("says that the stored list cannot be trusted, and asks for nothing then", async () => {
  await yesTo(await ask(wish(FAVORITES)))
  await tools.store.write("watch/candidates.json", "{")

  expect(await list()).toMatchObject({
    listed: 0,
    candidates: [],
    problem: expect.stringMatching(/cannot be read/) as string,
  })
  expect(
    await invoke("candidate_write", wish(LEARNED_ODDS), asker)
  ).toMatchObject({
    ok: false,
    status: 503,
    refusal: { reason: "damaged_list" },
  })
})

it("takes a rule by its name as well as a new one", async () => {
  // The rule that the paper bot starts with: `ruleMeant` finds it as a version of the catalog, or not at all.
  const answer = await invoke(
    "candidate_write",
    { series: [ONE], claim: "It earns.", rule: defaultPlan().rule },
    asker
  )
  expect(answer).toMatchObject({ ok: true, value: { kind: "asked" } })
})

it("needs the owner for the writing, and an account that may backtest for both", async () => {
  expect(isChange("candidate_write")).toBe(true)
  expect(isChange("candidates_list")).toBe(false)
  expect(WITHOUT_ASKING).toContain("candidates_list")

  const member = { userId: "somebody", role: "member" } as const
  for (const [name, input] of [
    ["candidates_list", {}],
    ["candidate_write", wish(FAVORITES)],
  ] as const)
    expect(
      await invoke(name, input, { ...asker, viewer: member }),
      name
    ).toMatchObject({
      ok: false,
      status: 403,
      refusal: { reason: "not_allowed" },
    })
})
