/** The numbers of the judge for programs. Each says where it comes from. */

/** Names how the judge counts. One that counts another way gets another name, and starts without checks. */
export const PROGRAM_JUDGE_FORM = "p1"

/** The share of all proven programs that may be false: the owner's number, as for the JSON rules. */
export const ACCEPTED_FALSE = 0.1

/**
 * What every batch of first readings holds, and when its words are not believed any more.
 * 20 fakes, 4 plants of size 1.25 and 2 misses stand as they were proposed. NOT FOUND: a `margin` that spares an
 * honest judge and catches a lab one minute early in one batch. `numbers-study.ts` says so for 0 to 8.
 */
export const PROGRAM_BATCH = {
  fakes: 20,
  plants: 4,
  plantSize: 1.25,
  margin: 1,
  misses: 2,
} as const
