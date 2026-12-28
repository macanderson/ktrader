/** Builders for the tests in this folder. Nothing in the app imports this, and all numbers are made up. */
import { DOLLAR } from "../units"
import type { LiveBooks, RiskAcceptance } from "./budget"

/** 10 AM in New York on a Monday. */
export const NOW = Date.UTC(2026, 11, 28, 15)

export const acceptance = (
  changes: Partial<RiskAcceptance> = {}
): RiskAcceptance => ({
  id: "acceptance-1",
  acceptedTs: NOW - 60_000,
  budget: 50 * DOLLAR,
  maxOrderContracts: 10,
  ruleChecksum: "r1-made-up",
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
/** Zero is what a time is when something never happened. */
export const NO_MOMENT = [...NO_NUMBER, 0, -1, NOW - 0.5, `${NOW}`] as const
export const NO_NAME = [MISSING, undefined, null, "", " ", 7, NaN, {}] as const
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
export const unreadable = (): unknown =>
  new Proxy(
    {},
    {
      get() {
        throw new Error("This cannot be read.")
      },
    }
  )
