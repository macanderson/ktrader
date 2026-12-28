import { expect, it } from "vitest"

import {
  byKind,
  exactly,
  isAmount,
  isCount,
  isId,
  isInteger,
  isMoment,
  isNumber,
  isOdds,
  isPrice,
  isText,
  listOf,
  oneOf,
  orNull,
  recordOf,
  shape,
} from "./check"

it("knows numbers from everything that only looks like one", () => {
  for (const bad of [NaN, Infinity, -Infinity, "1", null, undefined, [1], {}])
    for (const check of [
      isNumber,
      isAmount,
      isOdds,
      isInteger,
      isCount,
      isPrice,
      isMoment,
    ])
      expect(check(bad)).toBe(false)
})

it("draws every limit where the column behind it does", () => {
  expect([-0.1, 0, 1, 1.1].map(isOdds)).toEqual([false, true, true, false])
  expect([-1, 0, 10_000, 10_001, 0.5].map(isPrice)).toEqual([
    false,
    true,
    true,
    false,
    false,
  ])
  expect([2 ** 31 - 1, 2 ** 31].map(isCount)).toEqual([true, false])
  expect([-(2 ** 53 - 1), 2 ** 53, 0.5].map(isInteger)).toEqual([
    true,
    false,
    false,
  ])
  expect(
    [-1, 0, Date.UTC(9999, 11, 31), Date.UTC(10_000, 0, 1)].map(isMoment)
  ).toEqual([false, true, true, false])
  expect(["", "a", "a\0"].map(isText)).toEqual([true, true, false])
  expect(["", "a", "a\0", "a".repeat(1_001)].map(isId)).toEqual([
    false,
    true,
    false,
    false,
  ])
})

it("looks inside lists, records and objects", () => {
  expect(listOf(isNumber)([1, 2])).toBe(true)
  expect(listOf(isNumber)([1, null])).toBe(false)
  expect(listOf(isNumber)({ length: 0 })).toBe(false)
  expect(recordOf(isNumber)({ a: 1 })).toBe(true)
  expect(recordOf(isNumber)({ a: "1" })).toBe(false)
  expect(recordOf(isNumber)({ "a\0": 1 })).toBe(false)
  expect(recordOf(isNumber)([1])).toBe(false)
  expect(orNull(isNumber)(null)).toBe(true)
  expect(orNull(isNumber)(undefined)).toBe(false)

  const isPoint = shape<{ x: number; y: number | null }>({
    x: isNumber,
    y: orNull(isNumber),
  })
  expect(isPoint({ x: 1, y: null, extra: true })).toBe(true)
  // A missing field is not the same as an empty one.
  expect(isPoint({ x: 1 })).toBe(false)
  for (const bad of [null, undefined, [], "x", 1])
    expect(isPoint(bad)).toBe(false)

  const isOnlyX = exactly<{ x: number }>({ x: isNumber })
  expect([{ x: 1 }, { x: 1, y: 1 }, { x: "1" }, {}].map(isOnlyX)).toEqual([
    true,
    false,
    false,
    false,
  ])
})

it("only accepts the words and kinds it was given", () => {
  const isSide = oneOf({ yes: true, no: true })
  expect(["yes", "no", "maybe", "toString", 1].map(isSide)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ])

  type Sample = { kind: "a"; n: number } | { kind: "b" }
  const isSample = byKind<Sample>({ a: { n: isNumber }, b: {} })
  expect(isSample({ kind: "a", n: 1 })).toBe(true)
  expect(isSample({ kind: "b" })).toBe(true)
  for (const bad of [{ kind: "a" }, { kind: "toString" }, { n: 1 }, null])
    expect(isSample(bad)).toBe(false)
})
