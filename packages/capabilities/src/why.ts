/**
 * Why a change is made and what it should bring. An agent gives both with every change to a
 * bot, a strategy or a setting, and the Research page shows them beside what came of it (the
 * owner's decision of 1 January 2027, no ADR number: cloud session). A person's click gives
 * neither.
 *
 * They are fields of the capability's own input, and so the log of changes keeps them with
 * the rest of the input. WHY NOT FIELDS OF THE ENTRY (`approval.ts`): an older version of the
 * app takes an entry with a field that it does not know for damage, and then the whole list.
 */
import { EXPERIMENT_SLUG } from "@ktrader/core/experiments"
import { z } from "zod"

const words = (missing: string) =>
  z.string({ error: missing }).trim().min(1, missing).max(1_000)

const reason = words(
  "Say why you make this change. The owner reads it on the Research page."
)
const expected = words(
  "Say what you expect of this change, with a number where you have one. The owner reads it on the Research page beside what came of it."
)
const expectedPercentADay = z.number().min(-100).max(1_000)
const experiment = z.string().regex(EXPERIMENT_SLUG).max(80)

/** Goes into the input of every capability of `TWEAKS` in `registry.ts`. */
export const why = {
  reason: reason.describe(
    "Why you make this change, in a sentence or two, with the numbers that led to it."
  ),
  expected: expected.describe(
    "What you expect of it, in a sentence, with a number where you have one. Say so when it should earn nothing by itself."
  ),
  expectedPercentADay: expectedPercentADay
    .optional()
    .describe(
      "How much you expect the bot to grow its account a day after this change, in percent: 2 for 2% a day. It is held against what the bot then makes. Left out when you cannot tell."
    ),
  experiment: experiment
    .optional()
    .describe(
      "The id of the experiment that this follows from, as experiments_list shows it."
    ),
}

export interface Why {
  reason: string
  expected: string
  expectedPercentADay: number | null
  experiment: string | null
}

const given = z.object({
  reason,
  expected,
  expectedPercentADay: expectedPercentADay.optional(),
  experiment: experiment.optional(),
})

/** What the input of a change that was written down says about it. Null for one from before it was asked for. */
export function whyOf(input: unknown): Why | null {
  const read = given.safeParse(input)
  if (!read.success) return null
  const { expectedPercentADay = null, experiment = null, ...words } = read.data
  return { ...words, expectedPercentADay, experiment }
}
