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
import { DOLLAR } from "../units"
import { openAccount, totalPnl } from "./account"
import type { Account } from "./account"
import {
  bookedLosses,
  followMoney,
  type LossBase,
  newRunBase,
  readLossBase,
} from "./loss-base"
import { lossStop } from "./limits"

const NOON = Date.UTC(2026, 11, 30, 17)
const DAY = 24 * 3_600_000

/** One thing that happens to the account: a profit or a loss in dollars, or money that a person moves. */
type Step = { made: number; bookedTs?: number } | { moved: number }

interface Played {
  account: Account
  kept: LossBase | null
}

/** The books after one step. */
function take(before: Account, step: Step, now: number): Account {
  if ("moved" in step) {
    const sum = Math.round(step.moved * DOLLAR)
    return { ...before, start: before.start + sum, cash: before.cash + sum }
  }
  const sum = Math.round(step.made * DOLLAR)
  const day = newYorkDay(step.bookedTs ?? now)
  const days = { ...before.days, [day]: (before.days[day] ?? 0) + sum }
  const after = { ...before, cash: before.cash + sum, days }
  return { ...after, peak: Math.max(before.peak, totalPnl(after)) }
}

/** Plays steps at one moment, and follows each one the way the trader does. */
const play = (
  from: Played | number,
  steps: readonly Step[],
  now = NOON
): Played =>
  steps.reduce<Played>(
    ({ account: before, kept }, step) => {
      const account = take(before, step, now)
      return { account, kept: followMoney(kept, before, account, now) }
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

  it("says the same as a fund's return, whatever happens in whatever order", () => {
    const random = createRandom(7)
    for (let round = 0; round < 200; round++) {
      let now = NOON
      let played = play(100, [])
      /** What a dollar that was in the account from the start on is worth now, its best, and what it was when the day began. */
      let dollar = 1
      let best = 1
      let morning = 1
      for (let step = 0; step < 60; step++) {
        const worth = played.account.start + totalPnl(played.account)
        const pick = random.uniform()
        if (pick < 0.1) {
          now += DAY
          morning = dollar
        } else if (pick < 0.4) {
          // Money that comes in, or up to 95% that goes out.
          const moved =
            random.uniform() < 0.5
              ? random.uniform() * 300
              : -random.uniform() * 0.95 * (worth / DOLLAR)
          played = play(played, [{ moved }], now)
        } else {
          // A bet makes or loses up to a fifth.
          const share = (random.uniform() - 0.5) * 0.4
          const made = (worth / DOLLAR) * share
          played = play(played, [{ made }], now)
          dollar *= 1 + share
          best = Math.max(best, dollar)
        }
        const { account, kept } = played
        const by = accountWorth(account, now, kept)
        expect(by.now).toBe(account.cash)
        expect(by.now / by.runStart).toBeCloseTo(dollar, 3)
        expect(by.now / by.best).toBeCloseTo(dollar / best, 3)
        expect(by.now / by.dayStart).toBeCloseTo(dollar / morning, 3)
        // Books that are saved and read again go on with the same base.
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
    for (const broken of [undefined, null, 5, "x", {}, { ...kept, run: "1" }])
      expect(readLossBase(broken, account)).toBeNull()
  })
})
