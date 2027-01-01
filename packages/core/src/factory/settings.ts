/** The numbers of the judge for programs. Each says where it comes from. */

/**
 * Names how the judge counts. One that counts another way gets another name, and starts without checks.
 * `FORM` of `.github/checks/judge.mjs` in the private repository follows it: a line of another form is not read.
 */
export const PROGRAM_JUDGE_FORM = "p2"

/** The forms whose first reading lets a candidate into the forward judge. Never add one that has written lines. */
const ADMITTING_FORMS: readonly string[] = []

/** The share of all proven programs that may be false: the owner's number, as for the JSON rules. */
export const ACCEPTED_FALSE = 0.1

/**
 * Whether a first reading lets a candidate into the forward judge. Off: the words and the ledger work, and
 * nobody is admitted. The guards passed their test, and days that were saved a minute early are seen by neither of
 * them: whoever turns it on answers for that. Decided by the lead session, 1 January 2027
 * (no ADR number: cloud session), after 300 made-up batches were seen. Turned on by a form in the list.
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
 *   the last 8 batches go back into doubt (ktrader-data#242).
 * - `canaryBar` 3.82: 3.72 times the spread of an honest canary that trades for nothing. 0 alarms in 300 honest
 *   batches, 300 in 300 whose lab was one minute early.
 */
export const PROGRAM_BATCH = {
  fakes: 20,
  plants: 3,
  plantSize: 1.25,
  margin: 3,
  misses: 2,
  canaryBar: 3.82,
} as const

/** How many live days a candidate gets for 28 that were read, and how many errors they have to lie above nothing. Not found yet. */
export const AGREEMENT = { days: 42, bar: 1.7 } as const
