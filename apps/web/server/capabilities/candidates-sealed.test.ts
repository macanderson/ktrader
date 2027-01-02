/**
 * What `candidates_list` and `bench_read` tell an agent while a candidate on sealed markets is
 * on the list. Two stores differ in the record of that candidate and in nothing else. To an
 * agent they have to be one, letter for letter, and to the owner they are two. The rule has its
 * own test: `packages/live/src/candidate-sealed.test.ts`.
 */
import {
  type CatalogVersion,
  findVersion,
} from "@ktrader/core/strategy/catalog"
import { candidateBar } from "@ktrader/core/watch/candidate"
import { startJudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import type { JudgedCandidate } from "@ktrader/core/watch/candidate-judge"
import { entryCountsFrom } from "@ktrader/live/candidate-door"
import { TELLS_OF_SEALED } from "@ktrader/live/candidate-sealed"
import { readCandidateList } from "@ktrader/live/candidate-store"
import {
  CANDIDATES_ACCEPTED,
  candidateTestsDocument,
  startCandidateTests,
} from "@ktrader/live/candidate-tests"
import { SEALED_WORDS } from "@ktrader/live/jobs/seal"
import { saveFirstDays } from "@ktrader/live/testing/candidate-days"
import { beforeEach, expect, it, vi } from "vitest"

import { readLabBench } from "../../lib/lab/bench/load"
import { OWNER, type TestTools, testTools } from "../testing/tools"
import type { StrategyBench } from "./bench"
import { candidatesPage, type CandidatesPage } from "./candidates-read"
import { type Asker, invoke } from "./invoke"

const seal = vi.hoisted(() => ({ result: null as string | null }))
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
beforeEach(() => void (seal.result = null))

const DAY = 86_400_000
/** A candidate on Bitcoin's 15 minutes counts from 18 January 2027 on, so only after that can it have earned a place. */
const THROUGH = Date.UTC(2027, 0, 28)
const SEALED_SERIES = "KXBTC15M"
const OPEN_SERIES = "KXETH15M"
const bar = (place: number, found: number): number =>
  candidateBar(place, found, CANDIDATES_ACCEPTED)

const version = (id: string): CatalogVersion => {
  const found = findVersion(id)
  if (!found) throw new Error(`The catalog has no ${id}. Take another one.`)
  return found
}
const SEALED_RULE = version("learned-odds@1")
const OPEN_RULE = version("learned-odds@2")

const asked = async (
  name: string,
  input: object,
  asker: Asker
): Promise<unknown> => {
  const answer = await invoke(name, input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value.value
}

interface Answers {
  candidates: CandidatesPage
  bench: StrategyBench
}

/** What an agent and the owner are told where the sealed candidate has earned its place or nothing, and the open one is at `wealth`. */
async function answers(
  series: string[],
  isFound: boolean,
  wealth: number
): Promise<Record<"agent" | "owner", Answers>> {
  const tools: TestTools = testTools()
  await saveFirstDays(tools.store)
  const asker: Asker = { viewer: OWNER, tools, via: "cli", conversation: null }
  for (const [{ rule }, on] of [
    [SEALED_RULE, series],
    [OPEN_RULE, [OPEN_SERIES]],
  ] as const)
    await asked(
      "candidate_write",
      { rule, series: on, claim: "It makes more than nothing a contract." },
      asker
    )
  const { entries } = await readCandidateList(tools.store)
  const judged = entries.map((entry): JudgedCandidate => {
    const began = startJudgedCandidate(entry, entryCountsFrom(entry))
    const isSealed = entry.place === 1
    const now = isSealed ? (isFound ? 99 : 0.5) : wealth
    return {
      ...began,
      last: THROUGH - DAY,
      test: { parts: began.test.parts.map(() => now), seen: 9, refused: 0 },
      earned:
        isSealed && isFound
          ? {
              ...{ ts: THROUGH - 3 * DAY, found: 0, isNew: true },
              ...{ wealth: 99, bar: bar(1, 0) },
            }
          : // At the highest bar it has its place, whatever became of the other.
            !isSealed && wealth >= bar(2, 0)
            ? {
                ...{ ts: THROUGH - DAY, found: isFound ? 1 : 0, isNew: true },
                ...{ wealth, bar: bar(2, isFound ? 1 : 0) },
              }
            : null,
    }
  })
  await candidateTestsDocument.save(tools.store, {
    ...startCandidateTests(),
    ...{ through: THROUGH, judged },
  })
  const [paper, real] = await Promise.all([
    tools.bot("paper"),
    tools.bot("real"),
  ])
  const owners = await readLabBench({
    paper: { ...paper, caller: "person" },
    real: { ...real, caller: "person" },
  })
  if (!owners.ok) throw new Error(owners.problem)
  return {
    agent: {
      candidates: (await asked("candidates_list", {}, asker)) as CandidatesPage,
      bench: (await asked("bench_read", { most: 500 }, asker)) as StrategyBench,
    },
    owner: {
      candidates: await candidatesPage(
        { before: null, most: 20 },
        { tools, caller: "person" }
      ),
      bench: owners.value,
    },
  }
}

const LOW = bar(2, 1) * 0.9
const MIDDLE = (bar(2, 1) + bar(2, 0)) / 2
const HIGH = bar(2, 0) * 1.1

it.each([
  ["low", LOW, "running", "candidate"],
  ["middle", MIDDLE, undefined, "candidate"],
  ["high", HIGH, "earned", "ready"],
])(
  "tells an agent the same of an open candidate at a %s wealth, whether the sealed one earned its place",
  async (_, wealth, test, state) => {
    const found = await answers([SEALED_SERIES], true, wealth)
    const notFound = await answers([SEALED_SERIES], false, wealth)
    for (const name of ["candidates", "bench"] as const) {
      expect(JSON.stringify(found.agent[name])).toBe(
        JSON.stringify(notFound.agent[name])
      )
      expect(JSON.stringify(found.owner[name])).not.toBe(
        JSON.stringify(notFound.owner[name])
      )
    }

    const [open, sealed] = found.agent.candidates.candidates
    expect(sealed).toMatchObject({ test: null, whyNoTest: SEALED_WORDS })
    expect(open?.test?.state).toBe(test)
    expect(open?.whyNoTest).toBe(
      test === undefined ? TELLS_OF_SEALED : undefined
    )
    const { judged } = found.agent.candidates
    expect(judged).toMatchObject({
      ...{ found: null, sealed: expect.stringMatching(/left out/) as string },
      earnedPlaces: test === "earned" ? [2] : [],
    })
    const leg = found.agent.bench.legs.find(
      (one) => one.version === OPEN_RULE.id && one.series === OPEN_SERIES
    )
    expect(leg?.state).toBe(state)
    if (state === "candidate") expect(leg?.needs[0]?.have).toBeNull()
    if (test === undefined)
      expect(leg?.because.text).toContain("How this rule stands would tell")
  }
)

it("keeps the trial of a candidate of which any series is sealed, wherever that one stands", async () => {
  // The names are kept in the order of the alphabet, so a sealed series can come second or first.
  for (const other of ["KXBNB15M", "KXSOL15M"]) {
    const { agent } = await answers([other, SEALED_SERIES], true, LOW)
    const legs = agent.bench.legs.filter(
      ({ version: id, series }) => id === SEALED_RULE.id && series !== null
    )
    expect(legs).toHaveLength(2)
    for (const { state, because } of legs) {
      expect(state).toBe("candidate")
      expect(because.text).toContain(SEALED_WORDS)
    }
    expect(agent.candidates.candidates[1]?.test).toBeNull()
  }
})
