import { describe, expect, it } from "vitest"

import {
  accountWorth,
  limitsBeside,
  limitsInForce,
  lossesCounted,
  PAPER_LIMITS,
} from "../money"
import { createRandom } from "../testing/random"
import { newYorkDay } from "../time"
import { CONTRACT, DOLLAR } from "../units"
import { flatPosition, openAccount, totalPnl } from "./account"
import type { Account } from "./account"
import { lossStop } from "./limits"
import {
  bookedLosses,
  followMoney,
  type LossBase,
  newRunBase,
  type OwnChange,
  readLossBase,
} from "./loss-base"

const NOON = Date.UTC(2026, 11, 30, 17)
const DAY = 24 * 3_600_000

/**
 * One thing that happens to the account, in dollars: a profit or a loss of a trade
 * that is bought and settled at once, money that a person moves, contracts that the
 * bot buys, or their result.
 */
type Step =
  | { made: number; bookedTs?: number }
  | { moved: number }
  | { buys: number; on: string }
  | { settles: string; made: number }

interface Played {
  account: Account
  kept: LossBase | null
}

/** The books after one step, and what it did to the contracts that the bot holds. */
function take(
  before: Account,
  step: Step,
  now: number
): { account: Account; own?: OwnChange } {
  const sum = (dollars: number): number => Math.round(dollars * DOLLAR)
  if ("moved" in step) {
    const { start, cash } = before
    const moved = sum(step.moved)
    return { account: { ...before, start: start + moved, cash: cash + moved } }
  }
  if ("buys" in step) {
    const held = before.positions[step.on] ?? flatPosition(step.on)
    const cost = sum(step.buys)
    // A contract costs a dollar here. Only the money counts.
    const position = {
      ...held,
      qty: held.qty + Math.ceil(step.buys * CONTRACT),
      cost: held.cost + cost,
    }
    const positions = { ...before.positions, [step.on]: position }
    return {
      account: { ...before, cash: before.cash - cost, positions },
      own: { ticker: step.on, before: held, after: position },
    }
  }
  const made = sum(step.made)
  const day = newYorkDay(("bookedTs" in step && step.bookedTs) || now)
  const days = { ...before.days, [day]: (before.days[day] ?? 0) + made }
  const ticker = "settles" in step ? step.settles : ""
  const held = before.positions[ticker] ?? flatPosition(ticker)
  const after = {
    ...before,
    cash: before.cash + made + held.cost,
    days,
    positions: { ...before.positions, [ticker]: flatPosition(ticker) },
  }
  return {
    account: { ...after, peak: Math.max(before.peak, totalPnl(after)) },
    own: { ticker, before: held, after: flatPosition(ticker) },
  }
}

/** Plays steps at one moment, and follows each one the way the trader does. */
const play = (
  from: Played | number,
  steps: readonly Step[],
  now = NOON
): Played =>
  steps.reduce<Played>(
    ({ account: before, kept }, step) => {
      const { account, own } = take(before, step, now)
      return { account, kept: followMoney(kept, before, account, now, own) }
    },
    typeof from === "number"
      ? { account: openAccount(from * DOLLAR), kept: null }
      : from
  )

/** What each limit that is a share of 20% counts: the loss so far, and the limit, in dollars. */
const measured = ({ account, kept }: Played, now = NOON) => {
  const shares = { maxDailyLoss: 0.2, maxTotalLoss: 0.2, maxDrawdown: 0.2 }
  const worth = accountWorth(account, now, kept)
  const limits = limitsInForce(PAPER_LIMITS, { shares }, worth)
  const lost = lossesCounted(account, { shares }, worth, now)
  const inDollars = (sum: number | null): number => (sum ?? NaN) / DOLLAR
  return {
    stop: lossStop(account, limits, now, lost),
    lost: {
      day: inDollars(lost.day),
      total: inDollars(lost.total),
      best: inDollars(lost.best),
    },
    limit: {
      day: inDollars(limits.maxDailyLoss),
      total: inDollars(limits.maxTotalLoss),
      best: inDollars(limits.maxDrawdown),
    },
    limits,
    counted: lost,
  }
}

describe("a loss limit that is a share, while money moves", () => {
  it("keeps nothing, and counts what was booked, while no money moves", () => {
    const { account, kept } = play(100, [{ made: 12 }, { made: -30 }])
    expect(kept).toBeNull()
    expect(measured({ account, kept })).toMatchObject({
      lost: { day: 18, total: 18, best: 30 },
      limit: { day: 20, total: 20, best: 22.4 },
      stop: "drawdown",
    })
  })

  it("keeps the share that was lost when most of the money is taken out", () => {
    // $100 lost $10. Then $60 are taken out: $30 are left of what would have been $33.33.
    const after = play(100, [{ made: -10 }, { moved: -60 }])
    const { lost, limit, stop } = measured(after)
    expect(lost.total).toBeCloseTo(100 / 30, 5)
    expect(limit.total).toBeCloseTo(20 / 3, 5)
    expect(stop).toBeNull()
    // $3.33 more make it a fifth of the $33.33, as another $10 would have of the $100.
    expect(measured(play(after, [{ made: -3.32 }])).stop).toBeNull()
    expect(measured(play(after, [{ made: -3.34 }])).stop).toBe("total_loss")
  })

  it("does not hide a loss behind money that is paid in", () => {
    // $100 lost $10, and $900 are paid in. A tenth is lost, so a tenth more ends the run, and not $200.
    const after = play(100, [{ made: -10 }, { moved: 900 }])
    expect(measured(after)).toMatchObject({
      lost: { day: 110, total: 110, best: 110 },
      limit: { day: 220, total: 220, best: 220 },
      stop: null,
    })
    expect(measured(play(after, [{ made: -109 }])).stop).toBeNull()
    expect(measured(play(after, [{ made: -110 }])).stop).toBe("total_loss")
  })

  it("still knows the share when the account was empty in between", () => {
    const empty = play(100, [{ made: -10 }, { moved: -90 }])
    expect(measured(empty)).toMatchObject({
      lost: { day: 0, total: 0, best: 0 },
      stop: null,
    })
    const refilled = measured(play(empty, [{ moved: 45 }]))
    expect(refilled.lost.total).toBeCloseTo(5, 5)
    expect(refilled.limit.total).toBeCloseTo(10, 5)
  })

  it("adds what comes in to an account that lost everything", () => {
    const { account, kept } = play(100, [{ made: -100 }, { moved: 50 }])
    expect(accountWorth(account, NOON, kept)).toEqual({
      now: 50 * DOLLAR,
      dayStart: 150 * DOLLAR,
      runStart: 150 * DOLLAR,
      best: 150 * DOLLAR,
    })
  })

  it("counts the best point and a profit that was taken out the same way", () => {
    // $100 became $200, and $150 of them are taken out. The best point is the $50 that are left.
    const after = play(100, [{ made: 100 }, { moved: -150 }])
    expect(measured(after)).toMatchObject({
      lost: { total: -25, best: 0 },
      limit: { total: 5, best: 10 },
      stop: null,
    })
    expect(measured(play(after, [{ made: -10 }])).stop).toBe("drawdown")
  })

  it("begins a day with what the account was worth the day before", () => {
    const after = play(100, [{ made: -10 }, { moved: -60 }])
    const next = measured(after, NOON + DAY)
    expect(next.lost.day).toBe(0)
    expect(next.limit.day).toBe(6)
    expect(next.lost.total).toBeCloseTo(100 / 30, 5)
    // A loss of the day before that is booked after midnight is not one of the new day.
    const late = play(after, [{ made: -3, bookedTs: NOON }], NOON + DAY)
    expect(measured(late, NOON + DAY).lost.day).toBeCloseTo(0, 5)
    const own = play(late, [{ made: -2.7 }], NOON + DAY)
    expect(measured(own, NOON + DAY).lost.day).toBeCloseTo(2.7, 5)
  })

  it("begins a new run with what today lost, and forgets the days before", () => {
    const { account, kept } = play(100, [{ made: -10 }, { moved: -60 }])
    const fresh = openAccount(account.cash, { days: account.days })
    const sameDay = measured({
      account: fresh,
      kept: newRunBase(kept, fresh, NOON),
    })
    expect(sameDay.lost.total).toBeCloseTo(100 / 30, 5)
    expect(sameDay.stop).toBeNull()
    expect(newRunBase(kept, openAccount(account.cash), NOON + DAY)).toBeNull()
  })

  it("counts a trade that was open when money moved by the share it had", () => {
    // $15 of $100 are at stake when $80 are taken out, and they are lost: 15%, and not three quarters of the $20 that were left.
    const bought = play(100, [{ buys: 15, on: "A" }])
    const lost = play(bought, [{ moved: -80 }, { settles: "A", made: -15 }])
    const { lost: so, limit, stop } = measured(lost)
    expect(stop).toBeNull()
    // $5 are left, 85% of $5.88.
    expect(so.total).toBeCloseTo(5 / 0.85 - 5, 5)
    expect(limit.total).toBeCloseTo((5 / 0.85) * 0.2, 5)
    // The other way round: $80 that are paid in do not make a loss of 15% smaller.
    const paid = play(bought, [{ moved: 100 }, { settles: "A", made: -15 }])
    expect(measured(paid).lost.total).toBeCloseTo(185 / 0.85 - 185, 5)
  })

  it("counts contracts that were bought before and after money moved by what was paid for each", () => {
    // $10 of $100, then $10 of the $40 that are left: a tenth and a quarter of the account.
    const { account, kept } = play(100, [
      { buys: 10, on: "A" },
      { moved: -60 },
      { buys: 10, on: "A" },
      { settles: "A", made: -20 },
    ])
    const { now, runStart } = accountWorth(account, NOON, kept)
    expect(now / runStart).toBeCloseTo(1 - 0.1 - 0.25, 6)
  })

  it("says what an account would have lost in which nobody moves money, whatever happens in whatever order", () => {
    const random = createRandom(7)
    const between = (low: number, high: number): number =>
      low + random.uniform() * (high - low)
    for (let round = 0; round < 200; round++) {
      let now = NOON
      let played = play(100, [])
      /** The other account, and its trades: what was paid for each in the real one, and how many of its dollars one of those is. */
      let other = 100
      let best = 100
      let morning = 100
      const open: Record<string, { cost: number; dollar: number }[]> = {}
      for (let step = 0; step < 60; step++) {
        const { account: before } = played
        const cash = before.cash / DOLLAR
        const worth = (before.start + totalPnl(before)) / DOLLAR
        const on = `T${Math.floor(between(0, 3))}`
        const pick = random.uniform()
        if (pick < 0.1) {
          now += DAY
          morning = other
        } else if (pick < 0.4) {
          // Up to $300 come in, or up to 95% of the cash goes out.
          const moved =
            random.uniform() < 0.5 ? between(0, 300) : -between(0, 0.95) * cash
          played = play(played, [{ moved }], now)
        } else if (pick < 0.7) {
          // A trade for up to a tenth of the account, as far as the cash goes.
          const cost = Math.min(0.99 * cash, between(0.01, 0.1) * worth)
          played = play(played, [{ buys: cost, on }], now)
          open[on] = [...(open[on] ?? []), { cost, dollar: other / worth }]
        } else if (open[on]) {
          const lots = open[on]
          const paid = lots.reduce((sum, { cost }) => sum + cost, 0)
          const each = random.uniform() < 0.5 ? -1 : between(0, 1)
          played = play(played, [{ settles: on, made: paid * each }], now)
          for (const { cost, dollar } of lots) other += cost * each * dollar
          best = Math.max(best, other)
          delete open[on]
        }
        const { account, kept } = played
        const by = accountWorth(account, now, kept)
        expect(by.now / by.runStart).toBeCloseTo(other / 100, 3)
        expect(by.now / by.best).toBeCloseTo(other / best, 3)
        expect(by.now / by.dayStart).toBeCloseTo(other / morning, 3)
        // Books that are saved and read again go on with the same one.
        const saved: unknown = JSON.parse(JSON.stringify(kept))
        expect(readLossBase(saved, account)).toEqual(kept)
      }
    }
  })
})

describe("a loss limit that is a sum, while money moves", () => {
  it("counts every cent as it was booked", () => {
    const { account, kept } = play(100, [
      { made: 5 },
      { made: -15 },
      { moved: -60 },
    ])
    const worth = accountWorth(account, NOON, kept)
    expect(lossesCounted(account, null, worth, NOON)).toEqual({
      day: 10 * DOLLAR,
      total: 10 * DOLLAR,
      best: 15 * DOLLAR,
    })
    // One of them can be a share and the others sums.
    expect(
      lossesCounted(account, { shares: { maxDrawdown: 0.5 } }, worth, NOON)
    ).toEqual({ day: 10 * DOLLAR, total: 10 * DOLLAR, best: 5 * DOLLAR })
  })
})

describe("the limits beside the losses that were booked", () => {
  it("leave the room that is left, so the two numbers can be read together", () => {
    const after = play(100, [{ made: -10 }, { moved: -60 }])
    const { limits, counted } = measured(after)
    const booked = bookedLosses(after.account, NOON)
    const beside = limitsBeside(booked, limits, counted)
    expect((beside.maxTotalLoss ?? 0) - booked.total).toBe(
      (limits.maxTotalLoss ?? 0) - counted.total
    )
    expect(beside.maxOpenLoss).toBe(limits.maxOpenLoss)
    // A limit that is off stays off, and one that is a sum stays that sum.
    const sums = { ...limits, maxTotalLoss: null, maxDailyLoss: 7 * DOLLAR }
    expect(
      limitsBeside(booked, sums, { ...counted, day: booked.day })
    ).toMatchObject({ maxTotalLoss: null, maxDailyLoss: 7 * DOLLAR })
  })
})

describe("a base that was saved", () => {
  it("counts only for the books that it is about", () => {
    const { account, kept } = play(100, [{ made: -10 }, { moved: -60 }])
    expect(kept).not.toBeNull()
    expect(readLossBase(kept, account)).toBe(kept)
    // An older bot booked a loss, or took over another balance, and carried the base along as it was.
    const lost = play({ account, kept: null }, [{ made: -1 }]).account
    const paid = play({ account, kept: null }, [{ moved: 1 }]).account
    for (const other of [lost, paid])
      expect(readLossBase(kept, other)).toBeNull()
    const broken = [
      undefined,
      null,
      5,
      "x",
      {},
      { ...kept, run: "1" },
      { ...kept, worth: 0 },
      { ...kept, dollar: undefined },
      { ...kept, dollar: { A: null } },
    ]
    for (const one of broken) expect(readLossBase(one, account)).toBeNull()
  })
})
