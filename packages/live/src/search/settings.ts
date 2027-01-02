/** Changes what the search is told: whether it runs, how much, with which plan and on what proof. */
import { axesOf, planProblem } from "@ktrader/core/search/plan"
import type { SearchPlan } from "@ktrader/core/search/plan"
import { canonicalRule } from "@ktrader/core/search/rule"
import type { DocumentStore } from "@ktrader/db"
import { updateDocument } from "@ktrader/db"

import { DATASETS } from "../jobs/history"
import { datasetProblem, shutFrom } from "./days"
import { loopProblem } from "./loop"
import { FIRST_SETTINGS, settingsDocument } from "./records"
import type { SearchProof, SearchSettings } from "./records"

export interface SettingsWish {
  isOn?: boolean
  minutesADay?: number
  hoursBetween?: number
  plan?: SearchPlan
  proof?: SearchProof
  by: string
  why: string
}

/** A plan from its JSON, or what is wrong with it in one sentence. */
export function readPlan(text: string): SearchPlan | string {
  try {
    const plan = JSON.parse(text) as SearchPlan
    const data = datasetProblem(plan.dataset)
    if (data !== null) return data
    const series = DATASETS.find(({ id }) => id === plan.dataset)?.series ?? ""
    const wrong = planProblem(plan, shutFrom(series))
    if (wrong !== null) return wrong
    // Whatever a round would fail on fails here.
    axesOf(plan)
    for (const { rule } of plan.known) canonicalRule(rule)
    return plan
  } catch (error) {
    return `The plan cannot be read: ${error instanceof Error ? error.message : String(error)}. Its form is SearchPlan in packages/core/src/search/plan.ts.`
  }
}

const merged = (
  was: SearchSettings,
  { by, why, ...wish }: SettingsWish,
  now: number
): SearchSettings => ({ ...was, ...wish, by, why, ts: now })

/** Why the change is refused, in one sentence. Null when it is not. Turning it off is never refused. */
export const changeProblem = (next: SearchSettings): string | null =>
  next.isOn ? loopProblem(next) : null

export async function wouldChange(
  store: DocumentStore,
  wish: SettingsWish,
  now: number
): Promise<string | null> {
  const { value } = await settingsDocument.load(store)
  return changeProblem(merged(value ?? FIRST_SETTINGS, wish, now))
}

/** Null when it is changed, or why it is not. */
export async function changeSettings(
  store: DocumentStore,
  wish: SettingsWish,
  now: number
): Promise<string | null> {
  let problem: string | null = null
  await updateDocument(store, settingsDocument, (value) => {
    const next = merged(value ?? FIRST_SETTINGS, wish, now)
    problem = changeProblem(next)
    return problem === null ? next : null
  })
  return problem
}
