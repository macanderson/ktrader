/** The numbers of the judge for programs. Each says where it comes from. */

/**
 * Names how the judge counts. One that counts another way gets another name, and starts without checks.
 * `FORM` of `.github/checks/judge.mjs` in the private repository follows it: a line of another form is not read.
 */
export const PROGRAM_JUDGE_FORM = "p2"

/** The forms whose first reading lets a candidate into the forward judge. Never add one that has written lines. */
const ADMITTING_FORMS: readonly string[] = ["p2"]

/** The share of all proven programs that may be false: the owner's number, as for the JSON rules. */
export const ACCEPTED_FALSE = 0.1

/**
 * Whether a first reading lets a candidate into the forward judge, and so to paper. On since both guards passed their
 * test. Days that were saved a minute early are seen by neither of them, so a first reading admits nobody to real
 * money (`Standing.admittedTo`). Decided by the lead session, 1 January 2027 (no ADR number: cloud session), after
 * 300 made-up batches were seen.
 */
export const FIRST_READING_ADMITS = ADMITTING_FORMS.includes(PROGRAM_JUDGE_FORM)

/**
 * What every batch of first readings holds, and when its words are not believed any more. 20 fakes and 2 misses are
 * given. The others were found on made-up batches (`guards-study.ts`, seeds 301 to 600), as the smallest that hold,
 * and held once more on fresh ones with this code (seeds 601 to 900). The second figures are:
 * - 3 plants of size 1.25: an honest judge is in false doubt in 4.6% of its batches (limit 5%, so narrowly), and one that finds
 *   half of what it should is shown within 5.
 * - `margin` 3: an honest judge is still on after 120 batches in 96.4% of runs (limit 95%). One that lets one fake
 *   of twenty pass is off within 8 batches in 95%. So when the sum switches the first reading off, the admissions of
 *   the last `recall` batches go back into doubt, the one that switched it off among them (`bookOf`).
 * - `canaryBar` 3.82: 3.72 times the spread of an honest canary that trades for nothing. 0 alarms in 300 honest
 *   batches, 300 in 300 whose lab was one minute early.
 */
export const PROGRAM_BATCH = {
  fakes: 20,
  plants: 3,
  plantSize: 1.25,
  margin: 3,
  misses: 2,
  recall: 8,
  canaryBar: 3.82,
} as const

/**
 * How many live days a candidate gets for 28 that were read, and how many errors they have to lie above nothing.
 * Decided 1 January 2027 by the agent that built it (no ADR number: cloud session), by a test on made-up days whose
 * rule was written down before (`forward-study.ts`). On fresh seeds 97.6% of the true ones get there that the first bar
 * just asks for, 1.8% of the worthless ones, and 3.4% of those that stop at their best moment: 1,500 of each, limits
 * 95% and 5%. 56 days were too few: 93.6% of the true ones.
 */
export const AGREEMENT = { days: 70, bar: 2.2 } as const
