/**
 * `candidates_list` and `candidate_write` as the agent, MCP, the command line and HTTP
 * get them. In this order:
 *
 * 1. the empty list, and what it says of the series that a candidate can name
 * 2. a candidate: what its card shows, and that it is written at once
 * 3. the list: newest first, in plain words, page by page
 * 4. what is refused, and what a line may be
 * 5. two at once, of two rules and of one
 * 6. a list that cannot be trusted, a rule by its name, a time that no date holds
 * 7. who may use the two capabilities
 * 8. how the test of each candidate stands: its own test on every page, tests that
 *    cannot be shown, a list with a problem of its own, a candidate that the judge's
 *    job has taken rounds for, and an answer that is too long for a model
 */
import type { ApprovalCard } from "@ktrader/capabilities/approval"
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
import { candidateBar } from "@ktrader/core/watch/candidate"
import {
  candidateDropsAt,
  startJudgedCandidate,
} from "@ktrader/core/watch/candidate-judge"
import type { JudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import { MOST_CLAIM_LENGTH } from "@ktrader/core/watch/candidate-list"
import { LIST_COMES_FIRST } from "@ktrader/live/candidate-standing"
import type {
  CandidatesStanding,
  CandidateTestTold,
} from "@ktrader/live/candidate-standing"
import {
  candidateListDocument,
  readCandidateList,
} from "@ktrader/live/candidate-store"
import {
  CANDIDATES_ACCEPTED,
  candidateTestsDocument,
  startCandidateTests,
} from "@ktrader/live/candidate-tests"
import { ALWAYS, judge, tookDays } from "@ktrader/live/jobs/testing/candidates"
import { SEALED_WORDS } from "@ktrader/live/jobs/seal"
import { seriesOfMarket } from "@ktrader/live/strategies"
import {
  momentOf,
  ONE as SAVED,
  saveFirstDays,
  windowsOf,
} from "@ktrader/live/testing/candidate-days"
import { saveDays } from "@ktrader/live/testing/gap-days"
import { beforeEach, expect, it, vi } from "vitest"

import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { type Asker, forModel, invoke } from "./invoke"
import { plainRule } from "./plain"
import { readApprovals } from "./store"

/** The made-up results here lie in the sealed weeks, so the seal is lifted. A test that shuts it sets null. */
const seal = vi.hoisted(() => ({ result: "made up" as string | null }))
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
beforeEach(() => void (seal.result = "made up"))

const MINUTE = 60_000
/** Bitcoin's 15-minute series comes first. It counts for a candidate from 18 January 2027 on (`seriesCountsFrom`). */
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
beforeEach(async () => {
  tools = testTools()
  asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
  // A candidate can name a series once a day of it is saved.
  await saveFirstDays(tools.store)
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
    dropsAt: string | null
    test: CandidateTestTold | null
  }[]
  older: number | null
  problem: string | null
  replayedOn: Record<string, string[]>
  countsLater: { series: string; from: string }[]
  withoutASavedDay: string[]
  judged: Pick<
    CandidatesStanding,
    "lastDay" | "acceptedFalseShare" | "found" | "problem"
  > & { earnedPlaces: number[] | null }
}

/** The test of an entry of this moment that the judge has not met, at this place and with so many found. */
const notMet = (place: number, ts: number, found = 0): CandidateTestTold => ({
  state: "not_met",
  countsFrom: new Date(ts).toISOString(),
  lastRound: null,
  rounds: 0,
  roundsRefused: 0,
  wealth: 1,
  needs: candidateBar(place, found, CANDIDATES_ACCEPTED),
  wayToItsPlace: 0,
  earned: null,
  ended: null,
  daysLeftOut: 0,
  leftOutNow: [],
})

/** What the reader answered. `invoke` gives every answer as `unknown`. */
const list = async (input: object = {}): Promise<Listed> => {
  const answer = await invoke("candidates_list", input, asker)
  if (!answer.ok || answer.value.kind !== "done")
    throw new Error(JSON.stringify(answer))
  return answer.value.value as Listed
}

/** Writes a candidate and answers with its card. Fails the test when it was refused. */
const write = async (
  input: object,
  via: Asker["via"] = asker.via
): Promise<ApprovalCard> => {
  const answer = await invoke("candidate_write", input, { ...asker, via })
  if (!answer.ok || !answer.value.approval)
    throw new Error(JSON.stringify(answer))
  return answer.value.approval
}

it("lists nothing before the first candidate, and names where a rule can be replayed", async () => {
  expect(await list()).toEqual({
    listed: 0,
    candidates: [],
    older: null,
    problem: null,
    // Only up-or-down contracts have a judge.
    replayedOn: {
      updown: seriesOfMarket("updown"),
      above: [],
      range: [],
    },
    countsLater: [{ series: BITCOIN, from: "2027-01-18T00:00:00.000Z" }],
    withoutASavedDay: [],
    // The judge has taken no day and met nobody.
    judged: {
      lastDay: null,
      acceptedFalseShare: CANDIDATES_ACCEPTED,
      found: 0,
      problem: null,
      earnedPlaces: [],
    },
  })
})

it("names the series without a saved day apart, and refuses a candidate for one before anything is written", async () => {
  tools = testTools()
  asker = { ...asker, tools }
  const { replayedOn, countsLater, withoutASavedDay } = await list()
  expect(replayedOn.updown).toEqual([])
  expect(countsLater).toEqual([])
  expect(withoutASavedDay).toEqual(seriesOfMarket("updown"))

  expect(await invoke("candidate_write", wish(FAVORITES), asker)).toEqual({
    ok: false,
    status: 400,
    refusal: {
      reason: "bad_series",
      error: `No day of ${ONE} is saved yet, so nothing could be judged on it. Write this candidate down when the first day is saved.`,
    },
  })
  expect(await readApprovals(tools.store, OWNER)).toEqual([])
})

it("says of a series that counts only from a later day when that is, and nothing once it has come", async () => {
  const FIRST = Date.UTC(2027, 0, 18)
  const countsFrom = ({ details }: ApprovalCard) =>
    details.find(({ label }) => label === "Counts from")?.value
  tools.clock.now = FIRST - 1
  expect((await list()).countsLater).toEqual([
    { series: BITCOIN, from: "2027-01-18T00:00:00.000Z" },
  ])
  const card = await write(wish(FAVORITES, { series: [ONE, BITCOIN] }))
  expect(countsFrom(card)).toBe("2027-01-18, 00:00 UTC")
  expect(card.outcome).toBe(
    "Wrote the candidate down at place 1. Markets that open from 2027-01-18, 00:00 UTC on count for it."
  )
  expect((await list()).candidates[0]?.test).toEqual(notMet(1, FIRST))
  // The date opens nothing: while the weeks are sealed an agent is told of no test on them.
  seal.result = null
  tools.clock.now = FIRST
  const shut = (await list()).candidates[0]
  // The day on which it is dropped follows from the entry, so it is no word about the test.
  expect(shut).toMatchObject({
    ...{ test: null, whyNoTest: SEALED_WORDS },
    dropsAt: "2028-01-18T00:00:00.000Z",
  })
  seal.result = "made up"

  tools.clock.now = FIRST
  expect((await list()).countsLater).toEqual([])
  expect(
    countsFrom(await write(wish(LEARNED_ODDS, { series: [BITCOIN] })))
  ).toBe("The moment it is written down")
})

it("shows everything that the entry holds", async () => {
  const { summary, details } = await write(
    wish(FAVORITES, { series: [OTHER, ONE], lineCents: 1.5 })
  )

  expect(summary).toMatch(/can never be changed or taken out/)
  expect(
    Object.fromEntries(details.map((one) => [one.label, one.value]))
  ).toMatchObject({
    "Replayed on": [ONE, OTHER].sort().join(", "),
    "Counts from": "The moment it is written down",
    Dropped: "365 days after that, unless it has earned its place by then",
    "Has to make": "More than 1.5¢ a contract after fees, on average",
    Claim: wish(FAVORITES).claim,
  })
  expect(details.map(({ label }) => label)).toEqual([
    "Strategy",
    "Rule",
    "Hash of the rule, whatever its size",
    "Replayed on",
    "Counts from",
    "Dropped",
    "Has to make",
    "Claim",
  ])
  expect((await list()).listed).toBe(1)
})

/** The details of the card, by their labels. It empties the list first: a rule is written once. */
const cardOf = async (input: object): Promise<Record<string, string>> => {
  tools = testTools()
  await saveFirstDays(tools.store)
  asker = { ...asker, tools }
  const { details } = await write(input)
  return Object.fromEntries(details.map((one) => [one.label, one.value]))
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

  expect((await list()).candidates[0]?.rule).toBe(card.Rule)
})

it("writes the entry down at once, in the agent's name", async () => {
  tools.clock.now = NOW + 3 * MINUTE
  const card = await write(wish(FAVORITES))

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
    by: { kind: "agent", id: OWNER.userId },
  })

  // A cent and a half is stored as a whole `Price`, never as a fraction of a dollar.
  await write(wish(LEARNED_ODDS, { lineCents: 1.5 }))
  expect((await readCandidateList(tools.store)).entries[1]?.line).toBe(150)
})

it("lists the newest first, in plain words, a page at a time", async () => {
  for (const [i, rule] of [
    FAVORITES,
    FAVORITES_PAY_MORE,
    LEARNED_ODDS,
  ].entries()) {
    tools.clock.now = NOW + i * MINUTE
    await write(wish(rule, { lineCents: i }))
  }
  const all = await list()

  expect(all.listed).toBe(3)
  expect(all.older).toBeNull()
  expect(all.candidates.map(({ place }) => place)).toEqual([3, 2, 1])
  expect(all.candidates[2]).toEqual({
    place: 1,
    written: new Date(NOW).toISOString(),
    by: "an agent",
    claim: wish(FAVORITES).claim,
    strategy: `version:${versionOf(FAVORITES)?.id ?? ""}`,
    rule: plainRule(FAVORITES),
    ruleHash: bodyHash(FAVORITES),
    series: [ONE],
    lineCents: 0,
    dropsAt: new Date(candidateDropsAt(NOW)).toISOString(),
    test: notMet(1, NOW),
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
  await write(wish(larger))
  tools.clock.now = NOW + MINUTE
  await write(wish(own))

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
    await write(wish(rule))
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

it("refuses what could not be written down", async () => {
  await write(wish(FAVORITES))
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
    // These would end in a write that the store refuses, or in an entry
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
  // Only the first one was ever written down.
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

it("writes two at once, each at its own place", async () => {
  const cards = await Promise.all([
    write(wish(FAVORITES)),
    write(wish(LEARNED_ODDS), "cli"),
  ])
  expect(cards.map(({ state }) => state)).toEqual(["done", "done"])
  expect((await list()).candidates.map(({ place }) => place)).toEqual([2, 1])
})

it("writes one rule once, however often it is sent", async () => {
  await write(wish(FAVORITES))
  expect(
    await invoke(
      "candidate_write",
      wish(FAVORITES, { claim: "It wins more often." }),
      { ...asker, via: "cli" }
    )
  ).toMatchObject({
    ok: false,
    refusal: {
      error: expect.stringMatching(/written down already.*place 1\b/) as string,
    },
  })
  expect((await list()).listed).toBe(1)
})

it("says that the stored list cannot be trusted, and writes nothing then", async () => {
  await write(wish(FAVORITES))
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
  await write({
    series: [ONE],
    claim: "It earns.",
    strategy: `version:${version.id}`,
  })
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
  expect(answer).toMatchObject({ ok: true, value: { kind: "done" } })
})

it("shows a list with its problem when an entry holds a time that no date can hold", async () => {
  await write(wish(FAVORITES))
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

it("needs an account that may backtest", async () => {
  // The list is one document for the whole deployment: ktrader's own research. When
  // this test fails because members may backtest, three things come first. Give the
  // list an owner, or every member reads it and writes into it. Its tests are numbers
  // worked out from Kalshi's results: a member reads them only when the source rights
  // table allows that use (`rightsProblem`). And they are results of rules on paper:
  // the notice of CFTC Rule 4.41 stands beside them (`AGENTS.md`, "Source rights" and
  // "Performance numbers").
  expect(isChange("candidate_write")).toBe(true)
  expect(isChange("candidates_list")).toBe(false)

  const member = {
    userId: "somebody",
    role: "member",
    accountId: "someones",
  } as const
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

/** As many parts as a stored test has, each holding this wealth. */
const testWith = (wealth: number, seen: number): JudgedCandidate["test"] => ({
  parts: startJudgedCandidate(
    { place: 1, hash: "h", ts: 0 },
    null
  ).test.parts.map(() => wealth),
  seen,
  refused: 0,
})

/** Three candidates, a minute apart, as the store holds them. The first two are one idea (`isSameIdea`), the third is another. */
async function threeWrittenDown() {
  for (const [i, rule] of [FAVORITES, FAVORITES_PAY_MORE, ALWAYS].entries()) {
    tools.clock.now = NOW + i * MINUTE
    await write(wish(rule))
  }
  return (await readCandidateList(tools.store)).entries
}

it("tells each candidate its own test, newest first and on every page", async () => {
  const [first, second] = await threeWrittenDown()
  if (!first || !second) throw new Error("The entries were not written down.")
  const bar = candidateBar(2, 0, CANDIDATES_ACCEPTED)
  // The judge has met the first two. The second has earned its place.
  await candidateTestsDocument.save(tools.store, {
    ...startCandidateTests(),
    through: Date.UTC(2026, 11, 30),
    judged: [
      {
        ...startJudgedCandidate(first, null),
        last: NOW + 20 * MINUTE,
        test: testWith(2, 11),
      },
      {
        ...startJudgedCandidate(second, null),
        last: NOW + 20 * MINUTE,
        test: testWith(bar, 22),
        earned: {
          ts: NOW + 20 * MINUTE,
          found: 0,
          isNew: true,
          wealth: bar,
          bar,
        },
      },
    ],
  })
  const shown = ({ candidates }: Listed) =>
    candidates.map(({ place, test }) => [place, test?.state, test?.rounds])
  const ALL = [
    [3, "not_met", 0],
    [2, "earned", 22],
    [1, "running", 11],
  ]

  const all = await list()

  expect(shown(all)).toEqual(ALL)
  // Who has earned a place is not dropped.
  const dropsAt = new Date(candidateDropsAt(NOW)).toISOString()
  expect(all.candidates.map((one) => one.dropsAt)).toEqual([
    dropsAt,
    null,
    dropsAt,
  ])
  expect(all.judged).toEqual({
    lastDay: "2026-12-29",
    acceptedFalseShare: CANDIDATES_ACCEPTED,
    found: 1,
    problem: null,
    earnedPlaces: [2],
  })
  expect(all.problem).toBeNull()
  // One idea was found: the third, which is another, needs half of what its place asks alone.
  expect(all.candidates[0]?.test).toEqual(notMet(3, NOW + 2 * MINUTE, 1))
  expect(all.candidates[1]?.test).toMatchObject({
    countsFrom: new Date(NOW + MINUTE).toISOString(),
    lastRound: new Date(NOW + 20 * MINUTE).toISOString(),
    needs: bar,
    wayToItsPlace: 1,
    earned: {
      at: new Date(NOW + 20 * MINUTE).toISOString(),
      wealth: bar,
      needed: bar,
      foundBefore: 0,
      isNewIdea: true,
    },
  })
  expect(all.candidates[2]?.test).toMatchObject({
    countsFrom: new Date(NOW).toISOString(),
    // The idea that was found is its own, so its bar stands where it was.
    needs: candidateBar(1, 0, CANDIDATES_ACCEPTED),
    earned: null,
    ended: null,
    daysLeftOut: 0,
    leftOutNow: [],
  })
  expect(all.candidates[2]?.test?.wealth).toBeCloseTo(2, 12)

  // A page at a time, each candidate keeps its own.
  const pages: unknown[][] = []
  let before: number | null = null
  for (let page = 0; page < 3; page++) {
    const one = await list({ most: 1, before })
    pages.push(...shown(one))
    expect(one.judged).toEqual(all.judged)
    before = one.older
  }
  expect(before).toBeNull()
  expect(pages).toEqual(ALL)
  const two = await list({ most: 2, before: 3 })
  expect(shown(two)).toEqual(ALL.slice(1))

  const outcome = await invoke("candidates_list", {}, asker)
  if (!outcome.ok) throw new Error(JSON.stringify(outcome))
  expect(forModel("candidates_list", outcome.value)).not.toMatch(
    /undefined|NaN/
  )
})

it("names no day on which a test that has ended is dropped, whatever ended it", async () => {
  const [first, second] = await threeWrittenDown()
  if (!first || !second) throw new Error("The entries were not written down.")
  const dropped = candidateDropsAt(NOW)
  await candidateTestsDocument.save(tools.store, {
    ...startCandidateTests(),
    through: dropped,
    judged: [
      {
        ...startJudgedCandidate(first, null),
        stopped: { ts: dropped, why: "time_over" },
      },
      {
        ...startJudgedCandidate(second, null),
        last: NOW + 20 * MINUTE,
        stopped: { ts: NOW + 20 * MINUTE, why: "below_least" },
      },
    ],
  })

  const { candidates } = await list()

  expect(
    candidates.map(({ place, test, dropsAt }) => [
      place,
      test?.state,
      test?.ended?.why,
      dropsAt,
    ])
  ).toEqual([
    [3, "not_met", undefined, new Date(dropped).toISOString()],
    [2, "ended", "below_least", null],
    [1, "ended", "time_over", null],
  ])
})

it("shows the list without a test, and says why, when the stored tests cannot be used", async () => {
  const [first, second] = await threeWrittenDown()
  if (!first || !second) throw new Error("The entries were not written down.")
  const NOTHING = {
    lastDay: null,
    acceptedFalseShare: CANDIDATES_ACCEPTED,
    found: null,
    earnedPlaces: null,
  }

  // They cannot be read.
  await tools.store.write("watch/candidate-tests.json", "{")
  const unread = await list()
  expect(unread.listed).toBe(3)
  expect(unread.problem).toBeNull()
  expect(unread.candidates.map(({ place, test }) => [place, test])).toEqual([
    [3, null],
    [2, null],
    [1, null],
  ])
  expect(unread.judged).toEqual({
    ...NOTHING,
    problem: expect.stringMatching(/cannot be read/) as string,
  })

  // They are those of another list: the test at place 1 was kept for the second entry.
  await candidateTestsDocument.save(tools.store, {
    ...startCandidateTests(),
    through: Date.UTC(2026, 11, 30),
    judged: [{ ...startJudgedCandidate(second, null), place: 1 }],
  })
  const unfit = await list()
  expect(unfit.candidates.map(({ test }) => test)).toEqual([null, null, null])
  expect(unfit.judged).toEqual({
    ...NOTHING,
    problem: expect.stringMatching(
      /place 1 is not the one that its test was kept for.*is not written over/
    ) as string,
  })
})

it("shows no test beside a list that has a problem of its own", async () => {
  const [first, second] = await threeWrittenDown()
  if (!first || !second) throw new Error("The entries were not written down.")
  await candidateTestsDocument.save(tools.store, {
    ...startCandidateTests(),
    through: Date.UTC(2026, 11, 30),
    judged: [
      {
        ...startJudgedCandidate(first, null),
        last: NOW + 20 * MINUTE,
        test: testWith(2, 11),
      },
    ],
  })
  expect((await list()).candidates.map(({ test }) => test?.rounds)).toEqual([
    0, 0, 11,
  ])
  const NOTHING = {
    lastDay: null,
    acceptedFalseShare: CANDIDATES_ACCEPTED,
    found: null,
    earnedPlaces: null,
    problem: LIST_COMES_FIRST,
  }

  // The rule of the second entry under the hashes of the first: the test that was kept
  // for place 1 still fits by place and hash, and it is the test of another rule.
  const { value } = await candidateListDocument.load(tools.store)
  const entries = (value?.entries ?? []).map((entry) =>
    entry.place === 1 ? { ...entry, body: second.body } : entry
  )
  await tools.store.write("watch/candidates.json", JSON.stringify({ entries }))
  const changed = await list()
  expect(changed.listed).toBe(3)
  expect(changed.problem).toMatch(/place 1\b/)
  expect(changed.candidates.map(({ place, test }) => [place, test])).toEqual([
    [3, null],
    [2, null],
    [1, null],
  ])
  expect(changed.judged).toEqual(NOTHING)

  // A list that cannot be read holds no entry. It did not end before its tests.
  await tools.store.write("watch/candidates.json", "{")
  const lost = await list()
  expect(lost).toMatchObject({ listed: 0, candidates: [] })
  expect(lost.problem).toMatch(/cannot be read/)
  expect(lost.judged).toEqual(NOTHING)
})

it("says everything but the candidates before them, so that an answer that is cut for a model still holds it", async () => {
  // More candidates with the longest claim than a model is given of one answer.
  const claim = "x".repeat(MOST_CLAIM_LENGTH)
  for (let more = 1; more <= 22; more++) {
    tools.clock.now = NOW + more * MINUTE
    const price = { ...FAVORITES.filters.price, min: 70 + more }
    await write(
      wish(
        { ...FAVORITES, filters: { ...FAVORITES.filters, price } },
        { claim }
      )
    )
  }

  // One fewer than the list holds: the page goes on.
  const outcome = await invoke("candidates_list", { most: 21 }, asker)
  if (!outcome.ok || outcome.value.kind !== "done")
    throw new Error(JSON.stringify(outcome))
  const whole = outcome.value.value as Listed
  const text = forModel("candidates_list", outcome.value)

  expect(whole).toMatchObject({ listed: 22, older: 2 })
  expect(whole.candidates).toHaveLength(21)
  expect(text.length).toBeLessThan(JSON.stringify(whole).length)
  expect(text).toMatch(/\[Cut off here\. Ask for less to see the rest\.\]$/)
  // What is cut off is the end of the candidates, and nothing else.
  const head = text.slice(0, text.indexOf('"candidates":['))
  expect(JSON.parse(`${head}"candidates":[]}`)).toEqual({
    ...whole,
    candidates: [],
  })
})

it("lists a candidate with the rounds that the judge's job counted for it", async () => {
  // The series of the made-up saved days is one that a candidate can name.
  expect([ONE, OTHER]).toContain(SAVED.series)
  // Written down at the first midnight of the made-up days.
  tools.clock.now = momentOf(0)
  await write({
    rule: ALWAYS,
    series: [SAVED.series],
    claim: "It makes more than nothing a contract.",
  })
  await saveDays(tools.store, SAVED.id, [windowsOf(0), windowsOf(1)])
  expect((await list()).candidates[0]?.test).toEqual(notMet(1, momentOf(0)))

  // The job takes the first day: its eight windows close by two in the morning.
  expect((await judge(tools.store, momentOf(1, 5 * MINUTE))).did).toEqual(
    tookDays(1)
  )

  const { candidates, judged } = await list()
  expect(judged).toEqual({
    lastDay: "2026-12-20",
    acceptedFalseShare: CANDIDATES_ACCEPTED,
    found: 0,
    problem: null,
    earnedPlaces: [],
  })
  expect(candidates).toHaveLength(1)
  const test = candidates[0]?.test
  expect(test).toMatchObject({
    state: "running",
    countsFrom: "2026-12-20T00:00:00.000Z",
    lastRound: "2026-12-20T02:00:00.000Z",
    rounds: 8,
    roundsRefused: 0,
    needs: candidateBar(1, 0, CANDIDATES_ACCEPTED),
    earned: null,
    ended: null,
    daysLeftOut: 0,
    leftOutNow: [],
  })
  // Eight rounds are far from a place, and they are a number that JSON holds.
  expect(test?.wealth).toBeGreaterThan(0)
  expect(test?.wayToItsPlace).toBeGreaterThanOrEqual(0)
  expect(test?.wayToItsPlace).toBeLessThan(1)
})
