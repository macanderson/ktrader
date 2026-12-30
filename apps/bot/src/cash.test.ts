import { DOLLAR } from "@ktrader/core"
import { beforeEach, describe, expect, it } from "vitest"

import { CashWatch } from "./cash"

/** A time in seconds after noon of some day, in milliseconds. */
const at = (seconds: number): number => 1_800_000_000_000 + seconds * 1_000
/** How often the balance is asked for anyway. */
const EVERY = 30_000
/** No rule with turns. */
const NO_TURN = Infinity

let cash: CashWatch
/** The balance is asked for and answered at once. */
const read = (seconds: number, dollars = 100): boolean => {
  cash.ask(at(seconds))
  return cash.hear(dollars * DOLLAR, at(seconds), at(seconds))
}

beforeEach(() => {
  cash = new CashWatch()
  read(0)
})

describe("when the balance is asked for", () => {
  it("asks for nothing while nothing moves the cash and no turn is near", () => {
    expect(cash.isDue(at(20), EVERY, NO_TURN)).toBe(false)
    expect(cash.isDue(at(20), EVERY, at(60))).toBe(false)
  })

  it("asks at once after something that moved the cash, and not twice", () => {
    cash.want(at(10))
    expect(cash.isDue(at(10), EVERY, NO_TURN)).toBe(true)
    read(10)
    expect(cash.isDue(at(20), EVERY, NO_TURN)).toBe(false)
  })

  it("asks no more than once a second, however often the cash moves", () => {
    cash.want(at(10))
    read(10)
    cash.want(at(10.2))
    expect(cash.isDue(at(10.2), EVERY, NO_TURN)).toBe(false)
    expect(cash.isDue(at(10.9), EVERY, NO_TURN)).toBe(false)
    expect(cash.isDue(at(11), EVERY, NO_TURN)).toBe(true)
  })

  it("asks once in the two seconds before a turn", () => {
    expect(cash.isDue(at(57.9), EVERY, at(60))).toBe(false)
    expect(cash.isDue(at(58), EVERY, at(60))).toBe(true)
    read(58)
    expect(cash.isDue(at(59.5), EVERY, at(60))).toBe(false)
    // The next turn is asked for again.
    expect(cash.isDue(at(118), EVERY, at(120))).toBe(true)
  })

  it("asks again when no answer came, each time after a longer wait and never later than usual", () => {
    cash.want(at(10))
    const waits = [2, 3, 4, 5]
    let now = 10
    for (const wait of waits) {
      expect(cash.isDue(at(now), EVERY, NO_TURN)).toBe(true)
      cash.ask(at(now))
      cash.miss()
      expect(cash.isDue(at(now + wait - 0.1), EVERY, NO_TURN)).toBe(false)
      now += wait
    }
    expect(cash.isDue(at(now), EVERY, NO_TURN)).toBe(true)
    cash.ask(at(now))
    for (let n = 0; n < 100; n += 1) cash.miss()
    expect(cash.isDue(at(now + 30), EVERY, NO_TURN)).toBe(true)
    // An answer ends the long waits.
    read(now + 30)
    cash.want(at(now + 31))
    expect(cash.isDue(at(now + 31), EVERY, NO_TURN)).toBe(true)
  })
})

describe("a refusal for lack of money", () => {
  it("waits for a balance that was asked for after it", () => {
    cash.ask(at(9.9))
    expect(cash.isShort).toBe(false)
    cash.refuse(at(10), 90 * DOLLAR)
    expect(cash.isShort).toBe(true)
    // This answer was on its way before the refusal, so it says nothing about it.
    expect(cash.hear(100 * DOLLAR, at(9.9), at(10.1))).toBe(false)
    expect(cash.isShort).toBe(true)
    expect(cash.isDue(at(10.9), EVERY, NO_TURN)).toBe(true)
    expect(read(10.9, 5)).toBe(true)
    expect(cash.isShort).toBe(false)
    // Only the first word after the refusal counts whatever else is under way.
    expect(read(12, 5)).toBe(false)
  })

  it("gives the same answer again to a look that is done twice", () => {
    cash.refuse(at(10), 90 * DOLLAR)
    expect(read(10, 5)).toBe(true)
    expect(cash.hear(5 * DOLLAR, at(10), at(10.3))).toBe(true)
  })

  it("lets an order cost what the balance says when that explains the refusal", () => {
    cash.refuse(at(10), 90 * DOLLAR)
    read(10, 5)
    expect(cash.most(at(10))).toBe(Infinity)
  })

  it("asks for half, and half again, when the balance pays for the order that was refused", () => {
    // A person has an order waiting. It holds back $60 of the $100, and the balance says $100.
    cash.refuse(at(10), 90 * DOLLAR)
    read(10)
    expect(cash.most(at(10))).toBe(45 * DOLLAR)
    cash.refuse(at(11), 45 * DOLLAR)
    read(11)
    expect(cash.most(at(11))).toBe(22.5 * DOLLAR)
    // The turn is over. The next one begins with the whole sum.
    expect(cash.most(at(15.9))).toBe(22.5 * DOLLAR)
    expect(cash.most(at(16))).toBe(Infinity)
  })
})

it("moves every waiting time back with a clock that is set back", () => {
  cash.refuse(at(3_600), 90 * DOLLAR)
  read(3_600)
  cash.want(at(3_600.5))
  cash.setBack(3_600_000)
  expect(cash.isShort).toBe(false)
  expect(cash.most(at(4.9))).toBe(45 * DOLLAR)
  expect(cash.most(at(5))).toBe(Infinity)
  expect(cash.isDue(at(0.9), EVERY, NO_TURN)).toBe(false)
  expect(cash.isDue(at(1), EVERY, NO_TURN)).toBe(true)
})
