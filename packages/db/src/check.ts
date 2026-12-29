/**
 * Checks for data that comes back from storage. A document can be damaged, edited
 * by hand or left by an older version of the app, so its type is only a claim
 * until one of these has looked at it.
 *
 * The compiler keeps the lists complete: a field or word added to a contract type
 * does not compile until its check is added too.
 */
import { PRICE_ONE } from "@ktrader/core"

export type Check<T> = (value: unknown) => value is T

/** One check for every field of `T`. One that may be missing takes `optional`. */
export type Fields<T> = {
  [K in keyof Required<T>]: Check<
    undefined extends T[K] ? T[K] | undefined : T[K]
  >
}

export const isBoolean: Check<boolean> = (value) => typeof value === "boolean"

export const isNumber: Check<number> = (value): value is number =>
  typeof value === "number" && Number.isFinite(value)

/** Zero or more. */
export const isAmount: Check<number> = (value): value is number =>
  isNumber(value) && value >= 0

export const isOdds: Check<number> = (value): value is number =>
  isAmount(value) && value <= 1

/** Whole and small enough to be exact: cash, which may be negative. */
export const isInteger: Check<number> = (value): value is number =>
  Number.isSafeInteger(value)

/** A whole number from zero up that fits Postgres's `integer`. */
export const isCount: Check<number> = (value): value is number =>
  isInteger(value) && value >= 0 && value <= 2_147_483_647

export const isPrice: Check<number> = (value): value is number =>
  isCount(value) && value <= PRICE_ONE

/** Epoch milliseconds, between 1970 and the year 10000. */
export const isMoment: Check<number> = (value): value is number =>
  isAmount(value) && value < 253_402_300_800_000

/** Postgres cannot store the character with code zero. */
export const isText: Check<string> = (value): value is string =>
  typeof value === "string" && !value.includes("\0")

/** An id or a ticker. An index cannot hold very long ones. */
export const isId: Check<string> = (value): value is string =>
  isText(value) && value !== "" && value.length <= 1_000

export const orNull =
  <T>(check: Check<T>): Check<T | null> =>
  (value): value is T | null =>
    value === null || check(value)

/** For a field that older documents do not have. */
export const optional =
  <T>(check: Check<T>): Check<T | undefined> =>
  (value): value is T | undefined =>
    value === undefined || check(value)

export const listOf =
  <T>(check: Check<T>): Check<T[]> =>
  (value): value is T[] =>
    Array.isArray(value) && value.every(check)

export const recordOf =
  <T>(check: Check<T>): Check<Record<string, T>> =>
  (value): value is Record<string, T> =>
    isRecord(value) &&
    Object.entries(value).every(([key, item]) => isText(key) && check(item))

/** One of a fixed set of words. */
export const oneOf =
  <T extends string>(words: Record<T, true>): Check<T> =>
  (value): value is T =>
    typeof value === "string" && Object.hasOwn(words, value)

/** An object with at least these fields. Extra ones are ignored. */
export const shape =
  <T extends object>(fields: Fields<T>): Check<T> =>
  (value): value is T =>
    isRecord(value) && hasFields(value, fields)

/**
 * An object with these fields and no others. For instructions: a part that this
 * version of the app does not know can be as important as one that is missing.
 */
export const exactly = <T extends object>(fields: Fields<T>): Check<T> => {
  const isAtLeast = shape(fields)
  return (value): value is T =>
    isAtLeast(value) &&
    Object.keys(value).every((name) => Object.hasOwn(fields, name))
}

/** One of several objects told apart by their `kind`. */
export const byKind =
  <T extends { kind: string }>(kinds: {
    [K in T["kind"]]: Fields<Omit<Extract<T, { kind: K }>, "kind">>
  }): Check<T> =>
  (value): value is T =>
    isRecord(value) &&
    typeof value.kind === "string" &&
    Object.hasOwn(kinds, value.kind) &&
    hasFields(value, kinds[value.kind as T["kind"]])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function hasFields<T>(
  value: Record<string, unknown>,
  fields: Fields<T>
): boolean {
  for (const name in fields) if (!fields[name](value[name])) return false
  return true
}
