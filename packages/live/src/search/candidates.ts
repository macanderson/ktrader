/**
 * Writes survivors of the search down as candidates, at most `MOST_CANDIDATES` in any
 * `CANDIDATE_DAYS` days, those that came first before the others. From then on only markets
 * that open later judge them (`../candidate-store.ts`), and no result of the search counts.
 */
import { CANDIDATE_DAYS, MOST_CANDIDATES } from "@ktrader/core/search/tiers"
import { toRule } from "@ktrader/core/search/translate"

import { DATASETS } from "../jobs/history"
import type { JobTools } from "../jobs/report"
import { writeCandidateDown } from "../candidate-store"
import type { SearchState, Survivor } from "./records"

const DAY = 86_400_000
const WEEK_IS_FULL = `${MOST_CANDIDATES.toString()} rules became candidates in the last ${CANDIDATE_DAYS.toString()} days. It is next.`

/** Changes `state` in place. True when something in it is another now. */
export async function writeCandidates(
  { store, clock }: Pick<JobTools, "store" | "clock">,
  state: SearchState
): Promise<boolean> {
  let isChanged = false
  for (const one of state.survivors) {
    if (one.candidate !== null) continue
    const was = one.waitsFor
    const now = clock.now()
    const lately = state.survivors.filter(
      ({ candidateTs }) =>
        candidateTs !== null && candidateTs > now - CANDIDATE_DAYS * DAY
    ).length
    if (lately >= MOST_CANDIDATES) one.waitsFor = WEEK_IS_FULL
    else await writeOne({ store, clock }, one)
    isChanged ||= one.waitsFor !== was || one.candidateTs !== null
  }
  return isChanged
}

async function writeOne(
  { store, clock }: Pick<JobTools, "store" | "clock">,
  one: Survivor
): Promise<void> {
  const rule = toRule(one.rule)
  if (typeof rule === "string") {
    one.waitsFor = `No bot can trade it yet. ${rule}`
    return
  }
  const series = DATASETS.find(({ id }) => id === one.dataset)?.series
  if (!series) {
    one.waitsFor = `There is no dataset ${one.dataset}.`
    return
  }
  const written = await writeCandidateDown(
    store,
    {
      rule,
      series: [series],
      line: 0,
      claim: `Found by the search in round ${one.round.toString()}, rule ${one.hash}: ${one.words} It makes more than nothing a contract after fees.`,
      by: { kind: "agent", id: "search" },
    },
    () => clock.now()
  )
  // One that is there already was found before, by a person or by a run whose answer was lost.
  if (written.ok || written.error === "listed") {
    one.candidate = written.entry.place
    one.candidateTs = clock.now()
    one.waitsFor = null
  } else one.waitsFor = written.problem
}
