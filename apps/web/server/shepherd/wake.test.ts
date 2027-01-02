import { describe, expect, it } from "vitest"

import {
  ALARM_LASTS_MS,
  begun,
  CUT_OFF,
  dayOf,
  dueWake,
  ended,
  MOST_TRIES,
  NEVER_AWAKE,
  nextDayTs,
  researchTurn,
  TICKET_RESTS_MS,
  type ShepherdState,
  TRY_AGAIN_MS,
  type WatchAlarm,
} from "./wake"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOON = Date.UTC(2026, 11, 31, 12)

const alarm = (id: string, ts = NOON - HOUR): WatchAlarm => ({
  id,
  ts,
  title: "an edge may have faded",
  text: "Our odds lie closer to Kalshi's price.",
})

/** Lets the wake that is due begin and end, as the job does. */
function wake(
  state: ShepherdState,
  alarms: readonly WatchAlarm[],
  now: number,
  problem: { text: string; again: boolean } | null = null,
  hours: number | null = null
): ShepherdState {
  const due = dueWake(state, alarms, now, hours)
  if (!due) throw new Error("nothing is due")
  return ended(begun(state, due, { wake: "w", now }), problem, now + MINUTE)
}
const DOWN = { text: "No model could answer.", again: true }

describe("a day", () => {
  it("wakes it once from noon UTC on, and again on the next day", () => {
    expect(dueWake(NEVER_AWAKE, [], NOON)).toEqual({
      why: { day: "2026-12-31", alarms: [] },
      tries: 1,
    })
    const after = wake(NEVER_AWAKE, [], NOON)
    expect(dueWake(after, [], NOON + MINUTE)).toBeNull()
    expect(dueWake(after, [], NOON + DAY - 1)).toBeNull()
    expect(dueWake(after, [], NOON + DAY)?.why.day).toBe("2027-01-01")
  })

  it("belongs to the noon before it, whatever the hour is", () => {
    expect(dayOf(NOON - 1)).toBe("2026-12-30")
    expect(dayOf(NOON)).toBe("2026-12-31")
    expect(dayOf(NOON + DAY - 1)).toBe("2026-12-31")
    expect(nextDayTs(NOON - 1)).toBe(NOON)
    expect(nextDayTs(NOON)).toBe(NOON + DAY)
  })
})

describe("an alarm", () => {
  const asleep = wake(NEVER_AWAKE, [], NOON)

  it("wakes it once, also when the day has woken it already", () => {
    const due = dueWake(asleep, [alarm("a")], NOON + HOUR)
    expect(due).toEqual({ why: { day: null, alarms: [alarm("a")] }, tries: 1 })
    const after = wake(asleep, [alarm("a")], NOON + HOUR)
    expect(dueWake(after, [alarm("a")], NOON + 2 * HOUR)).toBeNull()
    expect(
      dueWake(after, [alarm("a"), alarm("b")], NOON + 2 * HOUR)?.why.alarms
    ).toEqual([alarm("b")])
  })

  it("shares its wake with the day", () => {
    const due = dueWake(NEVER_AWAKE, [alarm("a"), alarm("b")], NOON)
    expect(due?.why).toEqual({
      day: "2026-12-31",
      alarms: [alarm("a"), alarm("b")],
    })
    const after = wake(NEVER_AWAKE, [alarm("a"), alarm("b")], NOON)
    expect(dueWake(after, [alarm("a"), alarm("b")], NOON + HOUR)).toBeNull()
  })

  it("wakes nobody when it is a week old", () => {
    const old = alarm("a", NOON + HOUR - ALARM_LASTS_MS)
    expect(dueWake(asleep, [old], NOON + HOUR - 1)).not.toBeNull()
    expect(dueWake(asleep, [old], NOON + HOUR)).toBeNull()
  })

  it("never comes back while it can still wake it", () => {
    let state = wake(asleep, [alarm("a")], NOON + HOUR)
    for (let day = 1; day <= 400; day++) {
      const now = NOON + day * DAY
      expect(dueWake(state, [alarm("a")], now)?.why.alarms).toEqual([])
      state = wake(state, [alarm("a")], now)
    }
    // What is known does not grow with the years.
    expect(state.over.length).toBeLessThan(40)
  })
})

describe("a wake that does not end well", () => {
  it("is tried again after an hour, a few times and not for ever", () => {
    let state = NEVER_AWAKE
    for (let tries = 1; tries <= MOST_TRIES; tries++) {
      const now = NOON + (tries - 1) * TRY_AGAIN_MS
      expect(dueWake(state, [], now)?.tries).toBe(tries)
      state = wake(state, [], now, DOWN)
      expect(state.problem).toBe(DOWN.text)
      expect(dueWake(state, [], now + TRY_AGAIN_MS - 1)).toBeNull()
    }
    expect(dueWake(state, [], NOON + 20 * HOUR)).toBeNull()
    // The job goes on saying what is wrong until a wake ends well.
    expect(state.problem).toBe(DOWN.text)
    expect(wake(state, [], NOON + DAY).problem).toBeNull()
  })

  it("is not tried again when that would only cost the same again", () => {
    const spent = { text: "It has spent its limit.", again: false }
    const state = wake(NEVER_AWAKE, [], NOON, spent)
    expect(state.problem).toBe(spent.text)
    expect(dueWake(state, [], NOON + 5 * HOUR)).toBeNull()
  })

  it("does not hold up an alarm that rings in between", () => {
    const state = wake(NEVER_AWAKE, [], NOON, DOWN)
    expect(dueWake(state, [alarm("a")], NOON + 5 * MINUTE)).toEqual({
      why: { day: "2026-12-31", alarms: [alarm("a")] },
      tries: 1,
    })
  })

  it("counts as cut off when its process died, and is given up after as many tries", () => {
    let state = NEVER_AWAKE
    for (let tries = 1; tries <= MOST_TRIES; tries++) {
      const now = NOON + (tries - 1) * TRY_AGAIN_MS
      const due = dueWake(state, [], now)
      if (!due) throw new Error("nothing is due")
      expect(due.tries).toBe(tries)
      state = begun(state, due, { wake: "w", now })
      expect(state.problem).toBe(CUT_OFF)
    }
    expect(dueWake(state, [], NOON + 20 * HOUR)).toBeNull()
    expect(dueWake(state, [], NOON + DAY)?.tries).toBe(1)
  })
})

describe("research", () => {
  const asleep = wake(NEVER_AWAKE, [], NOON)
  const after = (state: ShepherdState, now: number) =>
    wake(state, [], now, null, 4)

  it("wakes it once in each turn, around the clock", () => {
    let state = asleep
    const turns: string[] = []
    for (let now = NOON; now < NOON + DAY; now += 15 * MINUTE) {
      const due = dueWake(state, [], now, 4)
      if (!due) continue
      expect(due).toMatchObject({ why: { day: null, alarms: [] }, tries: 1 })
      turns.push(due.why.research ?? "none")
      state = after(state, now)
    }
    expect(turns).toEqual([
      "2026-12-31T08:30",
      "2026-12-31T12:30",
      "2026-12-31T16:30",
      "2026-12-31T20:30",
      "2027-01-01T00:30",
      "2027-01-01T04:30",
      "2027-01-01T08:30",
    ])
  })

  it("has the same turns on every day, and the time before the first belongs to the day before", () => {
    expect(researchTurn(Date.UTC(2027, 0, 1, 0, 29), 4)).toBe(
      "2026-12-31T20:30"
    )
    expect(researchTurn(Date.UTC(2027, 0, 1, 0, 30), 4)).toBe(
      "2027-01-01T00:30"
    )
  })

  it("does not happen when it is switched off", () => {
    expect(dueWake(asleep, [], NOON + 5 * HOUR)).toBeNull()
  })

  it("lets the day and an alarm go first, and comes after them", () => {
    expect(dueWake(NEVER_AWAKE, [], NOON, 4)?.why).toEqual({
      day: "2026-12-31",
      alarms: [],
    })
    const rung = [alarm("a")]
    expect(dueWake(asleep, rung, NOON + HOUR, 4)?.why).toEqual({
      day: null,
      alarms: rung,
    })
    const calm = wake(asleep, rung, NOON + HOUR, null, 4)
    expect(dueWake(calm, rung, NOON + HOUR, 4)?.why.research).toBe(
      "2026-12-31T12:30"
    )
  })

  it("does not take the place of a day that is tried again", () => {
    const state = wake(NEVER_AWAKE, [], NOON, DOWN)
    expect(dueWake(state, [], NOON + 45 * MINUTE, 4)).toBeNull()
    expect(dueWake(state, [], NOON + TRY_AGAIN_MS, 4)).toEqual({
      why: { day: "2026-12-31", alarms: [] },
      tries: 2,
    })
  })

  it("that did not end well is tried again, and the next turn starts anew", () => {
    const now = NOON + HOUR
    const state = wake(asleep, [], now, DOWN, 4)
    expect(dueWake(state, [], now + TRY_AGAIN_MS - 1, 4)).toBeNull()
    expect(dueWake(state, [], now + TRY_AGAIN_MS, 4)?.tries).toBe(2)
    expect(dueWake(state, [], NOON + 5 * HOUR, 4)).toMatchObject({
      why: { research: "2026-12-31T16:30" },
      tries: 1,
    })
  })
})

describe("a ticket of the factory", () => {
  const ticket = { id: "ideas:1", run: 1 }

  it("wakes it once nothing else waits, once for each run of the ticket", () => {
    // The day comes first.
    expect(dueWake(NEVER_AWAKE, [], NOON, null, ticket)?.why).toEqual({
      ...{ day: "2026-12-31", alarms: [] },
    })
    const after = wake(NEVER_AWAKE, [], NOON)
    const due = dueWake(after, [], NOON + HOUR, null, ticket)
    expect(due?.why).toEqual({ day: null, alarms: [], ticket })
    // Research is due as well, and it comes before a ticket.
    expect(
      dueWake(after, [], NOON + HOUR, 1, ticket)?.why.research
    ).toBeDefined()
    if (!due) throw new Error("nothing is due")
    const over = ended(
      begun(after, due, { wake: "w", now: NOON + HOUR }),
      null,
      NOON + HOUR + MINUTE
    )
    expect(dueWake(over, [], NOON + 2 * HOUR, null, ticket)).toBeNull()
    const again = { ...ticket, run: 2 }
    expect(dueWake(over, [], NOON + 2 * HOUR, null, again)?.why.ticket).toEqual(
      again
    )
  })

  it("comes again after a while when it still waits and nobody took it", () => {
    const after = wake(NEVER_AWAKE, [], NOON)
    const one = (
      state: ShepherdState,
      now: number,
      problem: typeof DOWN | null
    ) => {
      const due = dueWake(state, [], now, null, ticket)
      if (!due?.why.ticket) throw new Error("the ticket wakes nobody")
      return ended(begun(state, due, { wake: "w", now }), problem, now)
    }
    // No model answered three times, or the wake ended well without the ticket.
    let down = after
    for (let hour = 1; hour <= MOST_TRIES; hour++)
      down = one(down, NOON + hour * HOUR, DOWN)
    const last = NOON + MOST_TRIES * HOUR
    for (const state of [down, one(after, last, null)]) {
      const rests = last + TICKET_RESTS_MS
      expect(dueWake(state, [], rests - 1, null, ticket)).toBeNull()
      expect(dueWake(state, [], rests, null, ticket)).toMatchObject({
        ...{ why: { ticket }, tries: 1 },
      })
    }
  })
})
