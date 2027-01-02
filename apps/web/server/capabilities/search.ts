/**
 * The search for strategies: `search_read` answers what the Search page of the Lab shows, and
 * `search_set` changes what the loop is told. The loop itself is the scheduled job `search`.
 *
 * `docs/search.md` has the whole. Nothing here starts a bot, and nothing here opens a day: `@ktrader/live/search/days` does
 * that for the loop alone.
 */
import type { InputOf } from "@ktrader/capabilities/registry"
import { planName } from "@ktrader/live/search/loop"
import {
  changeSettings,
  readPlan,
  type SettingsWish,
  wouldChange,
} from "@ktrader/live/search/settings"
import { readSearch } from "@ktrader/live/search/summary"

import type { Answer } from "../http"
import { type Detail, detail, plan } from "./change-words"
import { agentOf, type Changes, no, type Readers, yes } from "./handler"
import { at } from "./plain"

const when = (ts: number | null): string | null => (ts === null ? null : at(ts))

export const searchReaders: Pick<Readers, "search_read"> = {
  search_read: async (_, { tools }) => {
    const { changedTs, nextTs, rounds, survivors, ...read } = await readSearch(
      tools.store,
      tools.now()
    )
    return yes({
      ...read,
      changed: changedTs === 0 ? null : at(changedTs),
      next: when(nextTs),
      survivors: survivors.map(({ ts, rule, ...one }) => ({
        ...one,
        found: at(ts),
        // Not before it is a candidate: then only markets that open later count for both.
        toCarryOut:
          rule && one.candidate !== null
            ? {
                capability: "rule_commit" as const,
                input: { name: `Search ${one.hash}`, rule },
              }
            : null,
      })),
      rounds: rounds.map(({ startedTs, endedTs, ...one }) => ({
        ...one,
        started: at(startedTs),
        ended: at(endedTs),
      })),
    })
  },
}

/** What is asked for, with the plan read from its JSON. */
function wishOf(
  {
    isOn,
    minutesADay,
    hoursBetween,
    plan: text,
    proof,
    reason,
  }: InputOf<"search_set">,
  by: string
): Answer<SettingsWish> {
  const read = text === undefined ? undefined : readPlan(text)
  if (typeof read === "string") return no(400, "bad_plan", read)
  return yes({
    ...(isOn !== undefined && { isOn }),
    ...(minutesADay !== undefined && { minutesADay }),
    ...(hoursBetween !== undefined && { hoursBetween }),
    ...(read !== undefined && { plan: read }),
    ...(proof !== undefined && { proof }),
    ...{ by, why: reason },
  })
}

const detailsOf = (wish: SettingsWish): Detail[] => [
  ...(wish.isOn === undefined
    ? []
    : [detail("Search", wish.isOn ? "On" : "Off")]),
  ...(wish.minutesADay === undefined
    ? []
    : [detail("Minutes of computing a day", wish.minutesADay.toString())]),
  ...(wish.hoursBetween === undefined
    ? []
    : [detail("Hours between rounds", wish.hoursBetween.toString())]),
  ...(wish.plan === undefined
    ? []
    : [
        detail(
          "Plan",
          `${planName(wish.plan)}, lanes: ${wish.plan.lanes.map(({ id }) => id).join(", ")}`
        ),
      ]),
  ...(wish.proof === undefined
    ? []
    : [
        detail(
          "Proof",
          `${wish.proof.plan}: ${wish.proof.parityOff.toString()} of ${wish.proof.parityRules.toString()} rules unlike the backtest, ${wish.proof.emptyPassed.toString()} of ${wish.proof.emptyRounds.toString()} rounds without an edge sent a rule on, ${wish.proof.plantedFound.toString()} of ${wish.proof.plantedRounds.toString()} planted edges found`
        ),
      ]),
]

export const searchChanges: Pick<Changes, "search_set"> = {
  search_set: {
    async prepare(input, context) {
      const wish = wishOf(input, agentOf(context).agentId)
      if (!wish.ok) return wish
      const problem = await wouldChange(
        context.tools.store,
        wish.value,
        context.tools.now()
      )
      return problem === null
        ? plan(
            "Change the search for strategies. It starts no bot.",
            ...detailsOf(wish.value)
          )
        : no(409, "cannot_run", problem)
    },
    async run(input, context) {
      const wish = wishOf(input, agentOf(context).agentId)
      if (!wish.ok) return wish
      const problem = await changeSettings(
        context.tools.store,
        wish.value,
        context.tools.now()
      )
      return problem === null
        ? yes(
            "Changed the search. It goes by this from its next run on, within half an hour."
          )
        : no(409, "cannot_run", problem)
    },
  },
}
