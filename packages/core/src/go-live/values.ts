/**
 * Looks at values whose type is only a claim. They come from files, a database and an
 * exchange, so each one is copied once and looked at before anything is decided by it.
 */

/** Some fields of an object as they were read. Nobody has looked yet whether they make sense. */
export type Copy<K extends string> = Readonly<Record<K, unknown>>

/** Stands for a field that failed when it was read. No check lets it pass. */
const UNREADABLE = Symbol("unreadable")

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null

/**
 * Reads each of these fields exactly once. What is checked is then also what is used,
 * even when the original would answer something else the second time. Only the object's
 * own fields count: one that it inherits was not written down by anybody. Never throws.
 */
export function copyOf<K extends string>(
  value: unknown,
  keys: readonly K[]
): Copy<K> {
  const read = (key: K): unknown => {
    try {
      return isObject(value) && Object.hasOwn(value, key)
        ? value[key]
        : undefined
    } catch {
      return UNREADABLE
    }
  }
  // Every key is set, so that the copy inherits none of them either.
  return Object.fromEntries(keys.map((key) => [key, read(key)])) as Copy<K>
}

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

/** A name as `ruleChecksum` makes it. */
export const isRuleChecksum = (value: unknown): value is string =>
  typeof value === "string" && /^r1-[0-9a-f]{28}$/.test(value)

/** The full hash of a commit. Git writes only zeros where there is none. */
export const isCommit = (value: unknown): value is string =>
  typeof value === "string" && /^(?!0+$)[0-9a-f]{40}$/.test(value)
