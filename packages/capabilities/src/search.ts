/** The search for strategies (`docs/search.md`): how it stands, and what it is told. */
import { z } from "zod"

import { capability } from "./capability"
import { why } from "./why"

const count = (what: string) => z.int().min(0).max(1_000_000).describe(what)

export const searchCapabilities = {
  search_read: capability({
    title: "Read the search for strategies",
    description:
      "How the search for strategies stands, as on the Search page of the Lab. It scores many rules on past days, sends the best through tiers, and writes the few that are left down as candidates. problem says why it could not run, waitsFor what it waits for. reached counts the rules at each tier: copies are those with the very trades of another, effective is how many independent tries all rules were worth, and bar is what a rule has to reach because of them, in standard errors above zero. A survivor passed one check on days that the search had not seen: a filter and no proof, because older research saw those days. Only the markets after its entry as a candidate judge it. pairs says how much a survivor and a traded strategy buy the same and lose together. A correlation that is null is unknown, which is not independent. edges is how many independent edges the survivors are. A survivor with a candidate needs a paper bot of its own, and nothing starts one by itself: unless strategies_list has the name already, carry out its toCarryOut, which saves the rule, and make a bot on paper with bot_create that trades saved: and the id of the answer on the series of the candidate.",
    needs: "backtest",
    effect: "read",
    input: z.strictObject({}),
  }),
  search_set: capability({
    title: "Change the search for strategies",
    description:
      "Turns the search for strategies on or off, or changes how much it computes, its plan or the proof that it may run. What is left out stays. It is turned on only with a plan and a proof about that very plan: its numbers are those of the backtest, and made-up days without an edge send a rule on in 5 rounds of 100 at most. A round that has begun keeps its plan, so a new one waits until it is over.",
    needs: "backtest",
    effect: "setting",
    input: z
      .strictObject({
        ...why,
        isOn: z.boolean().optional(),
        minutesADay: z
          .int()
          .min(1)
          .max(600)
          .optional()
          .describe("Minutes of computing on a UTC day, at most."),
        hoursBetween: z
          .int()
          .min(1)
          .max(168)
          .optional()
          .describe("A round begins so many hours after the one before."),
        plan: z
          .string()
          .min(2)
          .max(200_000)
          .optional()
          .describe(
            "The whole plan as JSON, in the form SearchPlan of packages/core/src/search/plan.ts. A changed plan needs a new version."
          ),
        proof: z
          .strictObject({
            tiers: count("TIERS_VERSION of the code that the rounds ran with."),
            plan: z.string().max(100).describe('The plan: "my-plan@1".'),
            parityRules: count("Rules compared with the backtest."),
            parityOff: count("Those that were not the same trade by trade."),
            emptyRounds: count("Made-up rounds without an edge."),
            emptyPassed: count("Those that sent a rule on."),
            plantedRounds: count("Made-up rounds with a planted edge."),
            plantedFound: count("Those that found it."),
          })
          .optional(),
      })
      .refine(
        ({ isOn, minutesADay, hoursBetween, plan, proof }) =>
          [isOn, minutesADay, hoursBetween, plan, proof].some(
            (one) => one !== undefined
          ),
        "Give at least one thing to change."
      ),
  }),
}
