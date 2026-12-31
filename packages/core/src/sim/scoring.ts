/**
 * The way a test of a strategy counts. Raise this when the same days would give a strategy other
 * results than before. Every saved score says by which one it was made, and one of an older way
 * is not shown beside those of today: `readScores` in `packages/live/src/scores.ts` leaves out
 * those of the nights, and `withRecord` in `apps/web/app/strategies/load.ts` those of backtests.
 */
export const SCORING = 3
