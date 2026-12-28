/**
 * A desk arrives from the worker as an entirely new object, even when only one
 * price in it moved. This puts the unchanged parts of the old one back, so a
 * component that shows an unchanged part sees the very same object and is not
 * drawn again.
 */

type Fields = Record<string, unknown>

/** Whether its fields are all there is to it. A Map or a Date hides what it holds, so those are never compared. */
const isPlain = (value: unknown): value is Fields =>
  Array.isArray(value) ||
  (typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype)

/** Returns `before` when both hold the same data. Otherwise `next`, which it changes in place, with every equal part taken from `before`. */
export function share<T>(before: unknown, next: T): T {
  if (Object.is(before, next)) return next
  if (!isPlain(before) || !isPlain(next)) return next
  if (Array.isArray(before) !== Array.isArray(next)) return next

  const keys = Object.keys(next)
  let same = keys.length === Object.keys(before).length
  for (const key of keys) {
    const part = share(before[key], next[key])
    ;(next as Fields)[key] = part
    if (!Object.is(part, before[key]) || !(key in before)) same = false
  }
  return same ? (before as T) : next
}
