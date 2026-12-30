import { describe, expect, it } from "vitest"

import { createRandom } from "../testing/random"
import { qtyFromContracts, qtyToContracts } from "../units"
import { allocate } from "./allocation"
import type { Want } from "./allocation"

/** Wants in contracts, as "account/bot". */
const wants = (contracts: Record<string, number>): Want[] =>
  Object.entries(contracts).map(([name, count]) => ({
    accountId: name.split("/")[0] ?? "",
    botId: name,
    qty: qtyFromContracts(count),
  }))
/** The result in contracts. */
const share = (
  capacity: number,
  contracts: Record<string, number>,
  signalId = "signal-1"
): Record<string, number> =>
  Object.fromEntries(
    Array.from(
      allocate({
        signalId,
        capacity: qtyFromContracts(capacity),
        wants: wants(contracts),
      }),
      ([botId, qty]) => [botId, qtyToContracts(qty)]
    )
  )
const total = (given: Record<string, number>): number =>
  Object.values(given).reduce((sum, count) => sum + count, 0)

describe("sharing out a signal", () => {
  it("gives everybody what they want when there is enough", () => {
    expect(share(10, { a: 5, b: 3, c: 2 })).toEqual({ a: 5, b: 3, c: 2 })
  })

  it("gives equal shares when there is not", () => {
    expect(share(9, { a: 10, b: 10, c: 100 })).toEqual({ a: 3, b: 3, c: 3 })
  })

  it("gives everybody a part of a contract when there is less than one for each", () => {
    expect(share(6, { a: 9, b: 9, c: 9, d: 9 })).toEqual({
      a: 1.5,
      b: 1.5,
      c: 1.5,
      d: 1.5,
    })
    expect(share(1, { a: 0.16, b: 9, c: 9 })).toEqual({
      a: 0.16,
      b: 0.42,
      c: 0.42,
    })
  })

  it("shares out again what somebody does not need", () => {
    expect(share(12, { a: 2, b: 10, c: 10 })).toEqual({ a: 2, b: 5, c: 5 })
    expect(share(20, { a: 1, b: 4, c: 100 })).toEqual({ a: 1, b: 4, c: 15 })
  })

  it("lists a bot that gets nothing", () => {
    expect(share(0, { a: 1, b: 0 })).toEqual({ a: 0, b: 0 })
    expect(share(5, { a: 1, b: 0 })).toEqual({ a: 1, b: 0 })
    expect(share(5, {})).toEqual({})
  })
})

describe("the last hundredths of a contract", () => {
  const four = { a: 9, b: 9, c: 9, d: 9 }

  it("go to one account each", () => {
    const given = share(0.06, four)
    expect(Object.values(given).toSorted()).toEqual([0.01, 0.01, 0.02, 0.02])
  })

  it("follow from the signal, whatever the order of the wants", () => {
    const given = share(0.06, four)
    expect(share(0.06, four)).toEqual(given)
    expect(share(0.06, { d: 9, b: 9, a: 9, c: 9 })).toEqual(given)
  })

  it.each<[string, Record<string, number>]>([
    ["accounts", four],
    ["bots of two accounts", { "a/1": 9, "a/2": 9, "b/1": 9, "b/2": 9 }],
  ])(
    "go around, so that over many signals none of four %s is ahead",
    (_, asked) => {
      const sums = new Map<string, number>()
      const signals = 4_000
      for (let i = 0; i < signals; i++) {
        // Ids that differ as little as real ones do.
        const given = share(0.01, asked, `sample-first:SAMPLE-1:${i * 1_000}`)
        for (const [id, count] of Object.entries(given))
          sums.set(id, (sums.get(id) ?? 0) + qtyFromContracts(count))
      }
      expect(sums.size).toBe(4)
      for (const count of sums.values()) {
        expect(count).toBeGreaterThan(signals * 0.22)
        expect(count).toBeLessThan(signals * 0.28)
      }
    }
  )
})

describe("several bots of one account", () => {
  it("share the part of that account", () => {
    const given = share(8, { "a/1": 10, "a/2": 10, "b/1": 10 })
    expect(given).toEqual({ "a/1": 2, "a/2": 2, "b/1": 4 })
  })

  it("pass on among themselves what one does not need", () => {
    const given = share(8, { "a/1": 1, "a/2": 10, "b/1": 10 })
    expect(given).toEqual({ "a/1": 1, "a/2": 3, "b/1": 4 })
  })
})

describe("sizes", () => {
  const give = (capacity: number, qty: number): number | undefined =>
    allocate({
      signalId: "signal-1",
      capacity,
      wants: [{ accountId: "a", botId: "a/1", qty }],
    }).get("a/1")

  it("count to the hundredth of a contract", () => {
    expect(give(1_000, 250)).toBe(250)
    expect(give(250, 1_000)).toBe(250)
    expect(give(99, 1_000)).toBe(99)
    expect(give(1_000, 1)).toBe(1)
  })

  it.each([NaN, Infinity, -Infinity, -100, 100.5])(
    "that make no sense count as nothing: %s",
    (broken) => {
      expect(give(1_000, broken)).toBe(0)
      expect(give(broken, 1_000)).toBe(0)
    }
  )

  it("of a broken bot take nothing from the others", () => {
    expect(share(5, { a: NaN, b: 9, c: 9 })).toEqual({ a: 0, b: 2.5, c: 2.5 })
  })
})

it("refuses a bot that asks twice", () => {
  const twice = [...wants({ "a/1": 1 }), ...wants({ "a/1": 1 })]
  expect(() =>
    allocate({ signalId: "signal-1", capacity: 100, wants: twice })
  ).toThrow(/asks twice/)
})

it("holds for any wants", () => {
  const random = createRandom(11)
  const below = (limit: number): number => Math.floor(random.uniform() * limit)
  for (let i = 0; i < 500; i++) {
    const asked = Array.from({ length: below(12) }, (_, bot): Want => {
      return {
        accountId: `account-${below(5)}`,
        botId: `bot-${bot}`,
        qty: below(3_000),
      }
    })
    const capacity = below(6_000)
    const given = allocate({ signalId: `signal-${i}`, capacity, wants: asked })

    const byAccount = new Map<string, { want: number; got: number }>()
    for (const { accountId, botId, qty } of asked) {
      const got = given.get(botId) ?? NaN
      expect(Number.isInteger(got)).toBe(true)
      expect(got).toBeGreaterThanOrEqual(0)
      expect(got).toBeLessThanOrEqual(qty)
      const sum = byAccount.get(accountId) ?? { want: 0, got: 0 }
      byAccount.set(accountId, {
        want: sum.want + qty,
        got: sum.got + got,
      })
    }
    const accounts = [...byAccount.values()]
    const want = accounts.reduce((sum, account) => sum + account.want, 0)
    const got = accounts.reduce((sum, account) => sum + account.got, 0)
    // Nothing is left over while somebody still wants it.
    expect(got).toBe(Math.min(want, capacity))
    // Whoever has to do without has at most a hundredth of a contract less than anybody else.
    const most = Math.max(0, ...accounts.map((account) => account.got))
    for (const account of accounts)
      if (account.got < account.want)
        expect(account.got).toBeGreaterThanOrEqual(most - 1)
  }
})

it("adds up to the capacity", () => {
  const given = share(7.01, { "a/1": 9, "a/2": 9, b: 9, c: 1 })
  expect(total(given)).toBeCloseTo(7.01, 9)
})
