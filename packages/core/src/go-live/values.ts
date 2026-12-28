/**
 * Looks at values whose type is only a claim. They come from files, a database and
 * an exchange, so each one is looked at before anything is decided by it.
 */

/** A value as it arrives. Its type is only a claim until every field has been looked at. */
export type Unchecked<T> = { readonly [K in keyof T]?: unknown }

export const isRecord = (
  value: unknown
): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** A whole number that is small enough to be exact. */
export const isWhole = (value: unknown): value is number =>
  Number.isSafeInteger(value)

/** A moment in epoch milliseconds. Zero stands for "never" in this code base, so it is none. */
export const isMoment = (value: unknown): value is number =>
  isWhole(value) && value > 0

/** A name of some kind. One made of spaces names nothing. */
export const isName = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== ""
