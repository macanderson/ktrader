/** How the judge of the candidates stands with each leg of the bench (`bench-legs.ts`), as far as whoever asks may know it. */
import type { Rule } from "@ktrader/core"
import type { BenchCandidate } from "@ktrader/core/bench/leg-state"
import type { BenchSource } from "@ktrader/core/bench/states"
import type { BenchListed } from "@ktrader/live/bench-moves-sealed"
import {
  type CandidateTestTold,
  readCandidatesStanding,
} from "@ktrader/live/candidate-standing"

import type { BotTools } from "../../app/api/bot/service"
import { hashOf } from "../../app/strategies/hash"
import { logError } from "../log"
import { ruleOf } from "./candidates-read"

export interface TrialOfLeg {
  /** `bodyHash` of the rule. */
  hash: string
  series: string
  rule: Rule | null
  candidate: BenchCandidate
}

const JUDGE_PROBLEM =
  "The list of the judge could not be read, so no candidate is shown. Load the page again in a minute."

/** The furthest first. A trial that ended says least. */
const FURTHEST: readonly BenchCandidate["standing"][] = [
  "earned",
  "running",
  "not_met",
  "withheld",
  "unknown",
  "ended",
]

function candidateOf(
  place: number,
  test: CandidateTestTold | null,
  whyNoTest: string | null,
  series: number
): BenchCandidate {
  const nothing = { place, wealth: null, needs: null }
  if (whyNoTest !== null)
    return { ...nothing, standing: "withheld", why: whyNoTest }
  if (test === null) return { ...nothing, standing: "unknown", why: null }
  const { state, wealth, needs, ended } = test
  // One trial is about all of its series at once, so it is no proof for one of them alone.
  const together =
    series > 1 ? `Its ${series.toString()} series are judged as one.` : null
  return {
    ...{ place, standing: state, wealth, needs },
    why: ended ? ended.inWords : together,
  }
}

export async function readTrials({
  store,
  caller,
}: Pick<BotTools, "store" | "caller">): Promise<{
  found: TrialOfLeg[]
  /** What decides which moves an agent may hear of. Null when not all of it was read. */
  listed: BenchListed | null
  unread: BenchSource[]
  problems: string[]
}> {
  const read = await readCandidatesStanding(store, caller).catch(
    (error: unknown) => {
      logError("reading the candidates for the bench", error)
      return null
    }
  )
  if (read === null)
    return {
      ...{ found: [], listed: null },
      ...{ unread: ["judge"], problems: [JUDGE_PROBLEM] },
    }
  const { list, tests, whyNoTest, problem, sealedOpens } = read
  const problems = [list.problem, problem].filter((one) => one !== null)
  const entries: BenchListed["entries"][number][] = []
  const found = list.entries.flatMap((entry, at): TrialOfLeg[] => {
    const { place, body, series } = entry
    const rule = ruleOf(body)
    const hash = rule && hashOf(rule)
    if (hash === null) {
      problems.push(
        `The rule at place ${place.toString()} of the list of the judge cannot be read by this version of ktrader.`
      )
      return []
    }
    entries.push({ hash, entry })
    const candidate = candidateOf(
      place,
      tests?.[at] ?? null,
      whyNoTest[at] ?? null,
      series.length
    )
    return series.map((one) => ({ hash, series: one, rule, candidate }))
  })
  // Each of these problems is about a candidate that is missing or whose trial is not told.
  const isWhole = problems.length === 0
  return {
    found,
    listed: isWhole ? { entries, sealedOpens } : null,
    ...{ unread: isWhole ? [] : ["judge"], problems },
  }
}

/** Of several trials of one leg, the one that is furthest, and of those the newest. */
export const furthestOf = (
  found: readonly TrialOfLeg[]
): BenchCandidate | null =>
  found
    .map(({ candidate }) => candidate)
    .sort(
      (a, b) =>
        FURTHEST.indexOf(a.standing) - FURTHEST.indexOf(b.standing) ||
        b.place - a.place
    )[0] ?? null
