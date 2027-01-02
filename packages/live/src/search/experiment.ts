/**
 * Each round is one experiment of the registry, never one for each rule: registered with its
 * lane, its rules and its seed before the first of them is scored, and recorded as done with
 * what came out. The numbers of single rules stay in the documents of the search.
 */
import { searchRuleWords } from "@ktrader/core/search/rule"
import type { Lane, SearchPlan } from "@ktrader/core/search/plan"
import { survivorsOf } from "@ktrader/core/search/round"
import type { RoundState } from "@ktrader/core/search/round"
import {
  MOST_CHECKS,
  MOST_REPLAYS,
  NO_EDGE_LEVEL,
  TIERS_VERSION,
} from "@ktrader/core/search/tiers"
import {
  listExperiments,
  NO_EXPERIMENT_REGISTRY,
  recordExperimentResult,
  registerExperiment,
} from "@ktrader/db"
import type { Db, Viewer } from "@ktrader/db"

import type { Clock } from "../clock"
import type { SearchState } from "./records"

export const SEARCH_SUBJECT = "strategy-search"

interface Registry {
  viewer: Viewer
  clock: Clock
  openDb: () => Promise<Db | null>
}

const NO_REGISTRY =
  "The registry of experiments does not answer, and no round begins that is not registered."

const dayOf = (ts: number): string => new Date(ts).toISOString().slice(0, 10)
/** The last day of a span that ends at a midnight. */
const lastDayOf = (to: number): string => dayOf(to - 1)

export const experimentOf = (number: number): string =>
  `${SEARCH_SUBJECT}-round-${number.toString()}`

/** Registers a round. Null when it is registered, or why not, in one sentence. */
export async function beginExperiment(
  { viewer, clock, openDb }: Registry,
  plan: SearchPlan,
  lane: Lane,
  round: RoundState,
  { totals, rounds }: Pick<SearchState, "totals" | "rounds">
): Promise<string | null> {
  const db = await openDb()
  if (!db) return NO_REGISTRY
  const id = experimentOf(round.number)
  const before = await listExperiments(db, viewer, {
    subject: SEARCH_SUBJECT,
    limit: 100,
  })
  if (before === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
  const rules = round.to - round.from
  const answer = await registerExperiment(
    db,
    viewer,
    {
      id,
      title: `Round ${round.number.toString()} of the search: ${lane.id}`,
      question: `Is there a rule among the next ${rules.toString()} of this lane that earns after fees? ${lane.words}`,
      hypothesis: `At least 1 of them passes every tier of the search, which a round without any edge does in no more than ${(100 * NO_EDGE_LEVEL).toString()} of 100 cases.`,
      subject: SEARCH_SUBJECT,
      variation: {
        plan: `${plan.id}@${plan.version.toString()}`,
        lane: lane.id,
        seed: plan.seed,
        firstRule: round.from,
        rules,
        tiers: TIERS_VERSION,
      },
      data: {
        source: plan.dataset,
        from: dayOf(plan.search.from),
        to: lastDayOf(plan.check.to),
      },
      links: {},
      registeredBy: "search",
      // The page is the newest hundred. Older rounds are all of this same search.
      seen: [
        ...before.rows.map((one) => one.id),
        ...rounds.map(({ experiment }) => experiment),
      ],
      seenBefore: `${totals.scored.toString()} rules were scored in rounds before this one. Older research has seen the days of the check.`,
      luckPlan: `Every rule counts. The bar is what the best of all rules ever scored reaches by luck 5 times in 100, from whole days drawn again. At most ${MOST_REPLAYS.toString()} are replayed and ${MOST_CHECKS.toString()} checked.`,
    },
    clock.now()
  )
  if (answer === NO_EXPERIMENT_REGISTRY) return NO_REGISTRY
  if (answer.registered) return null
  const { clash } = answer
  // A run before this one registered it and then died.
  if ("experiment" in clash && clash.experiment.id === id) return null
  return `The registry refuses round ${round.number.toString()}: ${clash.kind}.`
}

/** Records what came of a round, and gives the id of its experiment. */
export async function endExperiment(
  { viewer, clock, openDb }: Registry,
  round: RoundState
): Promise<string> {
  const id = experimentOf(round.number)
  const db = await openDb()
  if (!db) throw new Error(NO_REGISTRY)
  const survivors = survivorsOf(round)
  const count = (many: number, what: string): string =>
    `${many.toString()} ${what}`
  const replayed = round.replays.filter(({ problem }) => problem === null)
  const result = [
    `${count(survivors.length, "rules")} of ${round.scored.toString()} passed every tier.`,
    `Scored ${count(round.scored, "rules")}, ${round.copies.toString()} of them with the very trades of another or with none. Worth ${Math.round(round.bar?.effective ?? 0).toString()} independent tries. The bar was ${(round.bar?.t ?? 0).toFixed(2)} standard errors, and ${round.passed.toString()} passed it.`,
    `${count(round.stands.length, "groups")} were replayed, ${replayed.length.toString()} passed that, and ${round.checks.length.toString()} were checked on later days.`,
    ...survivors.map(
      ({ hash, rule, check }) =>
        `${hash}: ${searchRuleWords(rule)} ${(check.plain.net / 100).toFixed(2)} cents a contract on ${check.plain.trades.toString()} trades of the check.`
    ),
  ].join("\n")
  const answer = await recordExperimentResult(
    db,
    viewer,
    id,
    {
      status: "done",
      verdict: survivors.length > 0 ? "passes" : "fails",
      result,
      luck: `A round without any edge sends a rule through with a chance of ${(100 * NO_EDGE_LEVEL).toString()} in 100 at most, after all rules tried so far.`,
    },
    clock.now()
  )
  if (answer === NO_EXPERIMENT_REGISTRY) throw new Error(NO_REGISTRY)
  if (!answer.recorded)
    throw new Error(`The result of ${id} was not recorded: ${answer.problem}.`)
  return id
}
