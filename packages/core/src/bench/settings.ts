/**
 * The numbers of the bench (`leg-state.ts`), in one place. Their source is issue 419 of
 * ktrader-data, part 2, which calls them proposals until results say better.
 */

/**
 * A stake that its own results took below this share of a whole one is no stake worth
 * naming: the leg rests. The issue asks for 14 days below it. This is about now alone, and
 * the log of moves (`moves.ts`) says since when a leg rests.
 */
export const REST_BELOW = 0.1

/** The share of what the test assumed would be filled that has to be filled on paper. */
export const FILLED_ON_PAPER = 0.8

/** Two programs that work out the same leg have to come this close, in cents a contract. */
export const PROGRAMS_AGREE_WITHIN_CENTS = 0.05
