/**
 * What `candidates_list` and `bench_read` tell an agent while a candidate on sealed markets is
 * on the list. Two stores differ in the rounds of that candidate and in what the judge made of
 * them. To an agent they have to be one, letter for letter, and to the owner they are two. The
 * rule has its own test: `packages/live/src/candidate-sealed.test.ts`.
 */
import type { Rule } from "@ktrader/core"
import { findVersion } from "@ktrader/core/strategy/catalog"
import {
  BARS_TELL_OF_SEALED,
  TELLS_OF_SEALED,
} from "@ktrader/live/candidate-sealed"
import { SEALED_WORDS } from "@ktrader/live/jobs/seal"
import { saveFirstDays } from "@ktrader/live/testing/candidate-days"
import { writeSealedWorlds } from "@ktrader/live/testing/sealed-worlds"
import { expect, it, vi } from "vitest"

import { readLabBench } from "../../lib/lab/bench/load"
import { OWNER, testTools } from "../testing/tools"
import type { StrategyBench } from "./bench"
import { candidatesPage, type CandidatesPage } from "./candidates-read"
import { type Asker, invoke } from "./invoke"

vi.mock("@ktrader/live/jobs/seal-lifted", () => ({ JANUARY_TEST_RESULT: null }))

const SEALED_SERIES = "KXBTC15M"

const ruleOf = (id: string): Rule => {
  const found = findVersion(id)
  if (!found) throw new Error(`The catalog has no ${id}. Take another one.`)
  return found.rule
}
/** Rules of the catalog, so that the bench has a leg for each candidate. */
const RULES = [
  "learned-odds@1",
  "learned-odds@2",
  "late-favorite@1",
  "above-98@1",
].map(ruleOf)

const newAsker = (): Asker => ({
  viewer: OWNER,
  tools: testTools(),
  via: "cli",
  conversation: null,
})

async function asked(
  name: string,
  input: object,
  asker: Asker
): Promise<unknown> {
  const answer = await invoke(name, input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value.value
}

interface Answers {
  candidates: CandidatesPage
  bench: StrategyBench
}

const toAgent = async (asker: Asker): Promise<Answers> => ({
  candidates: (await asked("candidates_list", {}, asker)) as CandidatesPage,
  bench: (await asked("bench_read", { most: 500 }, asker)) as StrategyBench,
})

async function toOwner({ tools }: Asker): Promise<Answers> {
  const [paper, real] = await Promise.all([
    tools.bot("paper"),
    tools.bot("real"),
  ])
  const bench = await readLabBench({
    paper: { ...paper, caller: "person" },
    real: { ...real, caller: "person" },
  })
  if (!bench.ok) throw new Error(bench.problem)
  const page = { before: null, most: 20 }
  return {
    candidates: await candidatesPage(page, { tools, caller: "person" }),
    bench: bench.value,
  }
}

it("tells an agent the same of worlds that differ in the sealed rounds alone", async () => {
  const seen = { differ: 0, kept: 0, told: 0 }
  for (let seed = 1; seed <= 40; seed++) {
    const worlds = [newAsker(), newAsker()]
    await writeSealedWorlds(
      worlds.map(({ tools }) => tools.store),
      { seed, rules: RULES }
    )
    const [agent, other] = await Promise.all(worlds.map(toAgent))
    const [owner, others] = await Promise.all(worlds.map(toOwner))
    if (!agent || !other || !owner || !others) throw new Error("No world.")
    for (const name of ["candidates", "bench"] as const)
      expect(JSON.stringify(agent[name]), `${name}, seed ${String(seed)}`).toBe(
        JSON.stringify(other[name])
      )
    expect(owner.candidates.problem).toBeNull()
    expect(owner.candidates.judged.problem).toBeNull()
    if (
      JSON.stringify(owner.candidates) !== JSON.stringify(others.candidates) &&
      JSON.stringify(owner.bench) !== JSON.stringify(others.bench)
    )
      seen.differ++

    const { candidates, judged } = agent.candidates
    if (judged.sealed !== undefined) {
      expect(judged.sealed).toBe(BARS_TELL_OF_SEALED)
      expect(judged.found).toBeNull()
    }
    for (const { series, test, whyNoTest } of candidates) {
      if (series.includes(SEALED_SERIES))
        expect({ test, whyNoTest }).toEqual({
          test: null,
          whyNoTest: SEALED_WORDS,
        })
      else if (test) seen.told++
      else {
        expect(whyNoTest).toBe(TELLS_OF_SEALED)
        seen.kept++
      }
    }
    // The bench says why too, where a kept trial decides the state of a leg.
    if (candidates.some(({ whyNoTest }) => whyNoTest === TELLS_OF_SEALED))
      expect(
        agent.bench.legs.some(({ because }) =>
          because.text.includes(TELLS_OF_SEALED)
        )
      ).toBe(true)
  }
  expect(seen.differ).toBeGreaterThan(30)
  expect(seen.kept).toBeGreaterThan(5)
  expect(seen.told).toBeGreaterThan(5)
})

it("keeps the trial of a candidate of which any series is sealed, wherever that one stands", async () => {
  // The names are kept in the order of the alphabet, so a sealed series can come second or first.
  for (const other of ["KXBNB15M", "KXSOL15M"]) {
    const asker = newAsker()
    await saveFirstDays(asker.tools.store)
    await asked(
      "candidate_write",
      {
        rule: RULES[0],
        series: [other, SEALED_SERIES],
        claim: "It makes more than nothing a contract.",
      },
      asker
    )
    const { candidates, bench } = await toAgent(asker)
    const legs = bench.legs.filter(
      ({ version, series }) => version === "learned-odds@1" && series !== null
    )
    expect(legs).toHaveLength(2)
    for (const { state, because } of legs) {
      expect(state).toBe("candidate")
      expect(because.text).toContain(SEALED_WORDS)
    }
    expect(candidates.candidates[0]?.test).toBeNull()
  }
})
