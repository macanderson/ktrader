/** How the search stands, for the Lab and for agents. It reads and changes nothing. */
import { coverageTotals } from "@ktrader/core/search/coverage"
import { barOfTries } from "@ktrader/core/search/luck"
import type { SearchRule } from "@ktrader/core/search/rule"
import { MOST_CANDIDATES, MOST_CHECKS_EVER } from "@ktrader/core/search/tiers"
import type { Ranged } from "@ktrader/core/search/together"
import { toRule } from "@ktrader/core/search/translate"
import type { Rule } from "@ktrader/core/rule"
import type { DocumentStore } from "@ktrader/db"

import { loopProblem, planName } from "./loop"
import {
  FIRST_SETTINGS,
  FIRST_STATE,
  settingsDocument,
  stateDocument,
} from "./records"
import type { RoundNote, SearchProof, SearchState } from "./records"

export interface SearchSummary {
  isOn: boolean
  /** Why it could not run, whether it is on or not. Null when it could. */
  problem: string | null
  why: string
  changedTs: number
  minutesADay: number
  hoursBetween: number
  plan: string | null
  proof: SearchProof | null
  /** What it waits for. Null while it works, and while it is off. */
  waitsFor: string | null
  nextTs: number | null
  /** The round under way. */
  round: {
    number: number
    lane: string
    stage: string
    scored: number
  } | null
  /** How many rules reached each tier, in all rounds that are over. */
  reached: SearchState["totals"] & { candidates: number }
  /** The first bar as it stands, in standard errors above zero. */
  bar: number
  mostChecks: number
  mostCandidates: number
  /** Rules scored in the last seven days, in rounds that are over. */
  lastWeek: number
  lanes: { id: string; words: string; tried: number; size: number | null }[]
  /** Combinations of columns that were opened. */
  regions: number
  /** The ones tried most, with the best t-value of each. */
  coverage: { region: string; tried: number; best: number; passed: number }[]
  edges: Ranged
  survivors: SurvivorLine[]
  /** The newest first. */
  rounds: RoundNote[]
}

export interface SurvivorLine {
  hash: string
  words: string
  round: number
  ts: number
  /** On the days of the check: cents a contract after fees, its standard error, and the trades. */
  cents: number
  error: number
  trades: number
  candidate: number | null
  waitsFor: string | null
  /** The rule as a bot trades it. Null when no bot can. */
  rule: Rule | null
  /** With the strategies that the bots trade and with those checked in the same round. */
  pairs: {
    name: string
    overlap: number
    /** Null where too few days have trades of both: unknown, and not independent. */
    daily: Ranged
    worstDays: Ranged
    worstWindowCents: number
    sharedDays: number
  }[]
}

const WEEK = 7 * 86_400_000
const SHOWN = 20

const tradable = (rule: SearchRule): Rule | null => {
  const read = toRule(rule)
  return typeof read === "string" ? null : read
}

export async function readSearch(
  store: DocumentStore,
  now: number
): Promise<SearchSummary> {
  const [read, kept] = await Promise.all([
    settingsDocument.load(store),
    stateDocument.load(store),
  ])
  const settings = read.value ?? FIRST_SETTINGS
  const state = kept.value ?? FIRST_STATE
  const { plan } = settings
  const isRunning = plan !== null && state.plan === planName(plan)
  return {
    isOn: settings.isOn,
    problem:
      kept.value === null && kept.etag !== null
        ? "The state of the search cannot be read."
        : loopProblem(settings),
    ...{ why: settings.why, changedTs: settings.ts },
    minutesADay: settings.minutesADay,
    hoursBetween: settings.hoursBetween,
    plan: plan && planName(plan),
    proof: settings.proof,
    waitsFor: settings.isOn ? state.waitsFor : null,
    nextTs: settings.isOn ? state.nextTs : null,
    round: state.round && {
      number: state.round.number,
      lane: state.round.lane,
      stage: state.round.stage,
      scored: state.round.scored,
    },
    reached: {
      ...state.totals,
      candidates: state.survivors.filter(({ candidate }) => candidate !== null)
        .length,
    },
    bar: barOfTries(state.totals.effective),
    mostChecks: MOST_CHECKS_EVER,
    mostCandidates: MOST_CANDIDATES,
    lastWeek: state.rounds
      .filter(({ endedTs }) => endedTs > now - WEEK)
      .reduce((sum, { scored }) => sum + scored, 0),
    lanes: (plan?.lanes ?? []).map(({ id, words }) => ({
      ...{ id, words },
      tried: isRunning ? (state.lanes[id]?.next ?? 0) : 0,
      size: isRunning ? (state.lanes[id]?.size ?? null) : null,
    })),
    regions: coverageTotals(state.coverage).regions,
    coverage: Object.entries(state.coverage)
      .map(([region, one]) => ({ region, ...one }))
      .toSorted((a, b) => b.best - a.best || b.tried - a.tried)
      .slice(0, SHOWN),
    edges: state.edges,
    survivors: state.survivors.toReversed().map((one) => ({
      rule: tradable(one.rule),
      ...{ hash: one.hash, words: one.words, round: one.round, ts: one.ts },
      cents: one.check.plain.net / 100,
      error:
        one.check.plain.t === 0
          ? 0
          : one.check.plain.net / one.check.plain.t / 100,
      trades: one.check.plain.trades,
      ...{ candidate: one.candidate, waitsFor: one.waitsFor },
      pairs: one.check.pairs.map(({ name, figures }) => ({
        name,
        overlap: figures.overlap.value,
        daily: figures.daily,
        worstDays: figures.worstDays,
        worstWindowCents: figures.worstWindow,
        sharedDays: figures.sharedDays,
      })),
    })),
    rounds: state.rounds.toReversed().slice(0, SHOWN),
  }
}
