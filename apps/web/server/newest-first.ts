/**
 * Names for documents that a store lists newest first. It lists names from A to Z, so the
 * time in front of them counts down.
 */

/** Far beyond any date, and 15 digits long, so that names of every year sort as numbers. */
const LAST_MOMENT = 999_999_999_999_999

export const newestFirst = (ts: number, id: string): string =>
  `${String(LAST_MOMENT - ts).padStart(15, "0")}-${id}`

/** The time in a name that `newestFirst` made. */
export const momentOf = (name: string): number =>
  LAST_MOMENT - Number(name.slice(0, 15))

/** For a name that comes from a request: it must not lead to a document outside of its folder. */
export const isNewestFirst = (name: string): boolean =>
  /^\d{15}-[\w-]{1,100}$/.test(name)
