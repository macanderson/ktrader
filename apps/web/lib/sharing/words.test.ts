import { DOLLAR } from "@ktrader/core/units"
import { expect, it } from "vitest"

import type { SharingRow, ToldResult } from "./api"
import { groupsOf, losingWith, sharedWords } from "./rows"
import { holdsWords, madeWords, sureWords } from "./words"

const told = (average: number, more: Partial<ToldResult> = {}): ToldResult => ({
  ...{ trades: 812, days: 70, sure: "beats_luck" },
  onTen: {
    average: average * DOLLAR,
    low: (average - 0.25) * DOLLAR,
    high: (average + 0.25) * DOLLAR,
  },
  ...more,
})

it("tells what ten dollars made or lost, and on how many trades", () => {
  expect(madeWords(told(0.5))).toBe(
    "For every $10 it put in, it made $0.50 on average, after fees. 812 trades on 70 days."
  )
  expect(madeWords(told(-0.5, { trades: 1, days: 1 }))).toBe(
    "For every $10 it put in, it lost $0.50 on average, after fees. 1 trade on 1 day."
  )
  expect(madeWords(told(0, { onTen: null, trades: 0 }))).toBe("No trade yet.")
})

it("gives the range of chance only where there is something to be sure of", () => {
  expect(sureWords(told(0.5))).toContain("between $0.25 and $0.75")
  expect(sureWords(told(0.5))).toContain("nothing certain about the days")
  expect(sureWords(told(0.5, { sure: "too_few" }))).not.toContain("between")
  expect(sureWords(told(-0.5, { sure: "lost" }))).toBe("It lost money here.")
})

it("counts open trades", () => {
  expect(holdsWords(0)).toBeNull()
  expect(holdsWords(1)).toMatch(/^It has 1 open trade\. It ends/)
  expect(holdsWords(2)).toMatch(/^It has 2 open trades\. Each ends/)
})

const row = (strategy: string, more: Partial<SharingRow> = {}): SharingRow => ({
  ...{ strategy, title: `Title of ${strategy}`, group: "River" },
  ...{ scores: null, unscored: "No test", offer: null, usedBy: [] },
  results: {
    ...{ asOfTs: 0, contracts: "Bitcoin" },
    ...{ test: told(1), paper: told(1), real: told(1) },
  },
  ...more,
})
const offer = (users: string[], isForAll = false) => ({
  ...{ name: "Calm river", explanation: "It waits.", isForAll, users },
})
const USERS = [
  { userId: "anna", name: "Anna" },
  { userId: "bert", name: "Bert" },
]

it("finds a strategy by what the super user or the users call it", () => {
  const rows = [
    row("a@1"),
    row("a@2", { offer: offer(["anna"]) }),
    row("b@1", { group: "Hill", offer: offer([]) }),
  ]
  const found = (onlyShared: boolean, text: string) =>
    groupsOf(rows, { onlyShared, text }).map(({ group, rows: some }) => [
      group,
      some.map(({ strategy }) => strategy),
    ])
  expect(found(false, "")).toEqual([
    ["River", ["a@1", "a@2"]],
    ["Hill", ["b@1"]],
  ])
  // One that was shared once and is not any more is not among the shared ones.
  expect(found(true, "")).toEqual([["River", ["a@2"]]])
  expect(found(true, " CALM ")).toEqual([["River", ["a@2"]]])
  expect(found(false, "nothing like it")).toEqual([])
})

it("says who has it", () => {
  expect(sharedWords(null, USERS)).toBe("Not shared")
  expect(sharedWords(offer([]), USERS)).toBe("Not shared")
  expect(sharedWords(offer(["bert"]), USERS)).toBe("Bert")
  expect(sharedWords(offer(["anna", "bert"]), USERS)).toBe("2 users")
  expect(sharedWords(offer(["anna"], true), USERS)).toBe("All users")
})

it("names those who trade it and would lose it, and nobody else", () => {
  const uses = ["anna", "bert"].map((userId) => ({
    ...{ userId, name: userId, isOn: true, holds: 0 },
  }))
  const shared = { usedBy: uses, offer: offer(["anna"]) }
  const names = (next: { isForAll: boolean; users: string[] }) =>
    losingWith(shared, next).map(({ userId }) => userId)
  expect(names({ isForAll: false, users: [] })).toEqual(["anna"])
  expect(names({ isForAll: false, users: ["anna"] })).toEqual([])
  expect(names({ isForAll: true, users: [] })).toEqual([])
})
