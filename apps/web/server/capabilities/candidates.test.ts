/**
 * `candidates_list` and `candidate_write` as the agent, MCP, the command line and HTTP
 * get them. In this order:
 *
 * 1. the empty list
 * 2. a request: what its card shows, and that only the owner's yes writes
 * 3. the list: newest first, in plain words, page by page
 * 4. what is refused before the owner is asked, and what a line may be
 * 5. two requests at once, and a rule that was written down while its request waited
 * 6. a list that cannot be trusted, a rule by its name, a time that no date holds
 * 7. who may use the two capabilities
 */
import { isChange } from "@ktrader/capabilities/registry"
import { defaultPlan, type Rule } from "@ktrader/core"
import { FAVORITES, FAVORITES_PAY_MORE } from "@ktrader/core/rules/favorites"
import { LEARNED_ODDS } from "@ktrader/core/rules/learned-odds"
import {
  bodyHash,
  STRATEGY_VERSIONS,
  versionName,
  versionOf,
} from "@ktrader/core/strategy/catalog"
import {
  candidateListDocument,
  readCandidateList,
} from "@ktrader/live/candidate-store"
import { seriesOfMarket } from "@ktrader/live/strategies"
import { beforeEach, expect, it } from "vitest"

import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { approve } from "./approve"
import { waitingTold } from "./candidates"
import { type Asker, forModel, invoke } from "./invoke"
import { WITHOUT_ASKING } from "./may-call"
import { plainRule } from "./plain"
import { readApprovals } from "./store"

const MINUTE = 60_000
/** Bitcoin's 15-minute series, the first of all: the watch waits with it for a test, so no candidate can name it yet. */
const [BITCOIN, ONE, OTHER] = seriesOfMarket("updown") as [
  string,
  string,
  string,
]
/** A rule of the catalog for the price levels of an hour. */
const LEVELS = STRATEGY_VERSIONS.find(({ rule }) => rule.market === "above")
  ?.rule as Rule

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
    written: string | null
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
  waitingForATest: { series: string; openFrom: string | null }[]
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
    // Only up-or-down contracts have a judge.
    replayedOn: {
      updown: seriesOfMarket("updown").slice(1),
      above: [],
      range: [],
    },
    waitingForATest: [{ series: BITCOIN, openFrom: null }],
    rounds: expect.stringMatching(/No candidate has rounds yet/) as string,
  })
})

it("says from when a waiting series can be named, once that day is set", () => {
  expect(
    waitingTold([
      { series: "ONE", until: null },
      { series: "TWO", until: Date.UTC(2027, 0, 18) },
      // No date holds it.
      { series: "THREE", until: Infinity },
      { series: "FOUR", until: Number.NaN },
    ])
  ).toEqual([
    { series: "ONE", openFrom: null },
    { series: "TWO", openFrom: "2027-01-18T00:00:00.000Z" },
    { series: "THREE", openFrom: null },
    { series: "FOUR", openFrom: null },
  ])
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

/** The details of the card that a request shows, by their labels. */
const cardOf = async (input: object): Promise<Record<string, string>> => {
  const answer = await invoke("candidate_write", input, asker)
  if (!answer.ok || answer.value.kind !== "asked")
    throw new Error(JSON.stringify(answer))
  return Object.fromEntries(
    answer.value.approval.details.map((one) => [one.label, one.value])
  )
}

it("names a rule on the card as the list will name it", async () => {
  const version = versionOf(LEARNED_ODDS)
  if (!version) throw new Error("The catalog has this rule.")
  // The catalog's rule, typed whole and with another size.
  const larger: Rule = {
    ...LEARNED_ODDS,
    size: { kind: "contracts", contracts: 40 },
  }
  expect((await cardOf(wish(larger))).Strategy).toBe(versionName(version))
  expect(
    (
      await cardOf({
        ...wish(larger),
        rule: undefined,
        strategy: `version:${version.id}`,
      })
    ).Strategy
  ).toBe(versionName(version))

  const own: Rule = {
    ...FAVORITES,
    entry: { kind: "edge", minEdge: 7, odds: "blended" },
  }
  expect((await cardOf(wish(own))).Strategy).toBe("A new rule")
})

it("shows the rule on the card as the entry will hold it, and not as it was typed", async () => {
  // Finer than the engine keeps a price: it trades at 70 cents.
  const typed: Rule = {
    ...FAVORITES,
    cooldown: 77,
    filters: {
      ...FAVORITES.filters,
      price: { ...FAVORITES.filters.price, min: 69.99996 },
    },
  }
  const held: Rule = {
    ...typed,
    filters: { ...typed.filters, price: { ...typed.filters.price, min: 70 } },
  }
  expect(plainRule(typed)).not.toBe(plainRule(held))

  const card = await cardOf(wish(typed))
  expect(card.Rule).toBe(plainRule(held))
  expect(card["Hash of the rule, whatever its size"]).toBe(bodyHash(held))

  await yesTo(await ask(wish(typed), "cli"))
  expect((await list()).candidates[0]?.rule).toBe(card.Rule)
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
    // Finer than a `Price` can hold: a hundredth of a cent is its step.
    [
      wish(LEARNED_ODDS, { lineCents: 1.005 }),
      400,
      "bad_line",
      /two decimals at most/,
    ],
    // A yes to these would end in a write that the store refuses, or in an entry
    // that no engine can read.
    [
      wish(LEARNED_ODDS, { claim: "It wins.\0More." }),
      400,
      "bad_claim",
      /code zero/,
    ],
    [
      wish({
        ...LEARNED_ODDS,
        filters: {
          ...LEARNED_ODDS.filters,
          price: { min: 19.999, max: 20.001 },
        },
      }),
      400,
      "bad_rule",
      /does not work at filters\.price/,
    ],
    [
      wish(LEVELS, { series: [...seriesOfMarket("above")] }),
      400,
      "bad_series",
      /Only a rule for up-or-down contracts/,
    ],
    // The watch waits with its series for a test that has not run.
    [
      wish(LEARNED_ODDS, { series: [ONE, BITCOIN] }),
      400,
      "bad_series",
      new RegExp(
        `^${BITCOIN} cannot be named yet\\. The watch judges nothing on its markets until a test of the strategy has run`
      ),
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
    { ...wish(LEARNED_ODDS), lineCents: -1 },
  ])
    expect(await invoke("candidate_write", input, asker)).toMatchObject({
      ok: false,
      status: 400,
      refusal: { reason: "bad_input" },
    })
})

it("takes every line of whole hundredths of a cent, however a computer spells it", async () => {
  // 0.1 + 0.2 is 0.30000000000000004, and 1.15 times 100 is a hair below 115.
  for (const lineCents of [0, 0.01, 0.07, 0.1 + 0.2, 1.15, 19.99, 99.99]) {
    const card = await cardOf(wish(LEARNED_ODDS, { lineCents }))
    expect(card["Has to make"], lineCents.toString()).toMatch(
      lineCents === 0 ? /^More than nothing/ : /^More than \d+(\.\d{1,2})?¢/
    )
  }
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
  // By the name that `strategies_list` gives a version of the catalog. A saved rule
  // goes the same way through `ruleMeant`, whose own tests have a database.
  const version = versionOf(LEARNED_ODDS)
  if (!version) throw new Error("The catalog has this rule.")
  await yesTo(
    await ask({
      series: [ONE],
      claim: "It earns.",
      strategy: `version:${version.id}`,
    })
  )
  expect((await list()).candidates[0]).toMatchObject({
    place: 1,
    strategy: `version:${version.id}`,
    ruleHash: bodyHash(LEARNED_ODDS),
  })

  // The rule that the paper bot starts with, given whole.
  const answer = await invoke(
    "candidate_write",
    { series: [ONE], claim: "It earns.", rule: defaultPlan().rule },
    { ...asker, via: "cli" }
  )
  expect(answer).toMatchObject({ ok: true, value: { kind: "asked" } })
})

it("shows a list with its problem when an entry holds a time that no date can hold", async () => {
  await yesTo(await ask(wish(FAVORITES)))
  const { value } = await candidateListDocument.load(tools.store)
  const entries = (value?.entries ?? []).map((entry) => ({
    ...entry,
    ts: 8_700_000_000_000_000,
  }))
  await tools.store.write("watch/candidates.json", JSON.stringify({ entries }))

  const shown = await list()
  expect(shown.problem).toMatch(/place 1\b/)
  expect(shown.candidates[0]).toMatchObject({ place: 1, written: null })
})

it("needs the owner for the writing, and an account that may backtest for both", async () => {
  // The list is one document for the whole deployment: ktrader's own research. When
  // this test fails because members may backtest, give the list an owner first, or
  // every member reads it and writes into it.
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
