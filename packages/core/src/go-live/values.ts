/**
 * Checks of values whose type is only a claim: they come from files, a database and an
 * exchange, so each one is looked at before anything is decided by it.
 */

/** A whole number that is small enough to be exact. */
export const isWhole = (value: unknown): value is number =>
  Number.isSafeInteger(value)

/** Nothing here happened before this. A time in seconds, or one that counts from zero, lies far below it. */
export const EARLIEST_TS = Date.UTC(2026, 0, 1)

/** A moment in epoch milliseconds. */
export const isMoment = (value: unknown): value is number =>
  isWhole(value) && value >= EARLIEST_TS

/** What a missing value turns into when it is written as text. */
const PLACEHOLDER = /^(undefined|null|nan|none|unknown)$/i

/** An id: letters, digits and a few signs, all of them visible. */
export const isId = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[\w\-:.]{1,64}$/.test(value) &&
  !PLACEHOLDER.test(value)
