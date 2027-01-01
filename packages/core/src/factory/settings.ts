/** The numbers of the judge for programs. Each says where it comes from. */

/**
 * Names how the judge counts. One that counts another way gets another name, and starts without checks.
 * `FORM` of `.github/checks/judge.mjs` in the private repository follows it: a line of another form is not read.
 */
export const PROGRAM_JUDGE_FORM = "p1"

/** The forms whose first reading lets a candidate into the forward judge. Never add one that has written lines. */
const ADMITTING_FORMS: readonly string[] = []

/** The share of all proven programs that may be false: the owner's number, as for the JSON rules. */
export const ACCEPTED_FALSE = 0.1

/**
 * Whether a first reading lets a candidate into the forward judge. Off: the words and the ledger work, and
 * nobody is admitted, because no rule was found yet that tells a batch whose lab is early from an honest one
 * (`numbers-study.ts`). Decided by the lead session, 1 January 2027 (no ADR number: cloud session), after 300
 * made-up batches were seen. It is turned on with the guards that pass their test, by a new form in the list.
 */
export const FIRST_READING_ADMITS = ADMITTING_FORMS.includes(PROGRAM_JUDGE_FORM)

/**
 * What every batch of first readings holds, and when its words are not believed any more.
 * `numbers-study.ts`, 300 made-up batches: 3 plants of size 1.25 are the smallest that meet their lines, and
 * narrowly. An honest judge is in false doubt in 4.6% of its batches (limit 5%), and one that finds half of what
 * it should is shown in 96.3% of five batches (limit 95%). 20 fakes and 2 misses are given, not found.
 * Found before `steadiness` widened the error of a result: to be asked again with the guards.
 * NOT FOUND: a `margin` that spares an honest judge and catches a lab one minute early in one batch. 3 is the
 * smallest that keeps the honest one on, and it catches the early lab in 15 of 100: see `FIRST_READING_ADMITS`.
 */
export const PROGRAM_BATCH = {
  fakes: 20,
  plants: 3,
  plantSize: 1.25,
  margin: 3,
  misses: 2,
} as const
