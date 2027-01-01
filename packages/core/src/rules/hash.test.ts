import { expect, it } from "vitest"

import { tallyKey } from "../edge-track"
import { legsKey } from "../plan-legs"
import { bodyHash, findVersion } from "../strategy/catalog"
import { onceForEach } from "./hash"
import { ruleHash } from "./schema"

it("does the work once for each object, also when it gave nothing", () => {
  let times = 0
  const work = onceForEach((value: { n: number }) => {
    times++
    return value.n === 0 ? undefined : value.n
  })
  const [none, one] = [{ n: 0 }, { n: 1 }]
  expect([none, one, none, one].map(work)).toEqual([undefined, 1, undefined, 1])
  expect(times).toBe(2)
  // Another object is asked again, however alike it is.
  expect(work({ n: 1 })).toBe(1)
  expect(times).toBe(3)
})

it("names a rule the same whether the object was seen before or not", () => {
  const rule = findVersion("learned-odds@12")?.rule
  if (!rule) throw new Error("The catalog lacks the version.")
  const set = (one: typeof rule) => [
    { id: "a", rule: one, markets: [{ series: "KXBTC15M", share: 1 }] },
  ]
  const namesOf = (one: typeof rule): string[] => [
    bodyHash(one),
    ruleHash(one),
    tallyKey("paper", one),
    tallyKey("live", one, "a"),
    legsKey(set(one)),
  ]
  const names = namesOf(rule)
  expect(namesOf(rule)).toEqual(names)
  expect(namesOf({ ...rule })).toEqual(names)
  expect(new Set(names).size).toBe(names.length)
  // A change is another object, and it gets names of its own.
  const { filters } = rule
  const maxSpread = filters.maxSpread + 1
  const other = { ...rule, filters: { ...filters, maxSpread } }
  expect(namesOf(other).some((name) => names.includes(name))).toBe(false)
})
