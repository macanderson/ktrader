/** Builders for the tests in this folder. Nothing in the app imports this, and all numbers are made up. */
import { DOLLAR } from "../units"
import type { LiveBooks, RiskAcceptance } from "./budget"
import { EARLIEST_TS } from "./values"

/** 10 AM in New York on a Monday. */
export const NOW = Date.UTC(2026, 11, 28, 15)

/** Written like `ruleChecksum` writes them. */
export const CHECKSUM = `r1-${"0a1b2c3".repeat(4)}`
export const OTHER_CHECKSUM = `r1-${"4d5e6f7".repeat(4)}`

export const acceptance = (
  changes: Partial<RiskAcceptance> = {}
): RiskAcceptance => ({
  id: "acceptance-1",
  acceptedTs: NOW - 60_000,
  budget: 50 * DOLLAR,
  maxOrderContracts: 10,
  ruleChecksum: CHECKSUM,
  ...changes,
})

export const books = (changes: Partial<LiveBooks> = {}): LiveBooks => ({
  acceptanceId: "acceptance-1",
  booked: 0,
  ...changes,
})

/** Stands for a field that is not there at all. */
const MISSING = Symbol("missing")

export type Path = readonly string[]

/** A copy with one field changed or taken out. An empty path changes the whole. */
export function setAt(target: unknown, path: Path, value: unknown): unknown {
  const [key, ...rest] = path
  if (key === undefined) return value === MISSING ? undefined : value
  const copy = { ...(target as Record<string, unknown>) }
  if (rest.length === 0 && value === MISSING) delete copy[key]
  else copy[key] = setAt(copy[key], rest, value)
  return copy
}

/** Everything that is not a number, or not one to count with. */
export const NO_NUMBER = [
  MISSING,
  undefined,
  null,
  NaN,
  Infinity,
  -Infinity,
  "1",
  true,
  {},
  [],
  0.5,
  2 ** 53,
] as const
/** Also times in seconds, and those that count from the start of a program. */
export const NO_MOMENT = [
  ...NO_NUMBER,
  0,
  -1,
  1,
  Math.floor(NOW / 1_000),
  EARLIEST_TS - 1,
  NOW - 0.5,
  `${NOW}`,
] as const
const NO_TEXT = [MISSING, undefined, null, "", " ", 7, NaN, {}, []] as const
/** What is written where there was no name. The last ones cannot be seen: a space without width and a byte order mark. */
export const NO_ID = [
  ...NO_TEXT,
  "undefined",
  "null",
  "NaN",
  "None",
  "unknown",
  "Unknown",
  "[object Object]",
  "\u200b",
  "\ufeff",
  "acceptance-1\u200b",
  "acceptance-1\n",
] as const
export const NO_CHECKSUM = [
  ...NO_ID,
  "r1-",
  "r1-made-up",
  "r2" + CHECKSUM.slice(2),
  CHECKSUM.slice(0, -1),
  `${CHECKSUM}0`,
  `${CHECKSUM}\n`,
  CHECKSUM.toUpperCase(),
] as const
export const NO_COMMIT = [
  ...NO_ID,
  "dev",
  "main",
  "latest",
  "1.4.0",
  "0123abc",
  "0".repeat(40),
  "A".repeat(40),
  "a".repeat(39),
  "a".repeat(41),
  `${"a".repeat(40)}\n`,
] as const
export const NO_RECORD = [
  MISSING,
  undefined,
  null,
  7,
  NaN,
  "x",
  [],
  {},
] as const
export const NO_SWITCH = [
  MISSING,
  undefined,
  null,
  false,
  0,
  1,
  NaN,
  "true",
  {},
] as const

export const show = (value: unknown): string =>
  typeof value === "symbol" || typeof value === "number"
    ? String(value)
    : `${JSON.stringify(value)}`

/** An object that fails as soon as anybody looks at a field of it. */
export function unreadable(): unknown {
  const fail = (): never => {
    throw new Error("This cannot be read.")
  }
  return new Proxy({}, { get: fail, has: fail, getOwnPropertyDescriptor: fail })
}

/** The same fields behind getters that answer each of these in turn, and the last one from then on. */
export function shifty(
  good: object,
  key: string,
  answers: readonly unknown[]
): unknown {
  let asked = 0
  return Object.defineProperty({ ...good }, key, {
    enumerable: true,
    get: () => answers[Math.min(asked++, answers.length - 1)],
  })
}
