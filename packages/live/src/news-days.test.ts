import type { CalendarEvent } from "@ktrader/core"
import { wasQuiet } from "@ktrader/core/live/calendar"
import { describe, expect, it } from "vitest"

import { blobLike } from "./jobs/testing/market"
import {
  keepNewsDays,
  newsDayDocument,
  readKnownEvents,
  readQuietTimes,
} from "./news-days"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const MIDNIGHT = Date.UTC(2027, 0, 12)
const PLACE = MIDNIGHT / DAY
const NAME = "news/days/2027-01-12.json"

/** Quiet from five minutes before `ts` to half an hour after it. */
const event = (id: string, ts: number): CalendarEvent => ({
  id,
  ts,
  title: `Event ${id}`,
  source: "BLS",
  url: null,
  impact: 3,
  topic: "inflation",
  quietFrom: ts - 5 * MINUTE,
  quietTo: ts + 30 * MINUTE,
  exact: true,
})

const readingsOf = async (
  store: ReturnType<typeof blobLike>,
  place = PLACE
): Promise<[number, string[]][] | null> => {
  const { value } = await newsDayDocument(place).load(store)
  return (
    value &&
    value.readings.map(({ ts, events }) => [ts, events.map(({ id }) => id)])
  )
}

describe("keepNewsDays", () => {
  it("writes the events of today and of tomorrow into the document of each day", async () => {
    const store = blobLike()
    const now = MIDNIGHT - 6 * HOUR
    await keepNewsDays(store, now, [
      event("over", now - 2 * HOUR),
      event("today", now + HOUR),
      // Quiet from five to midnight on.
      event("both", MIDNIGHT),
      event("tomorrow", MIDNIGHT + 13 * HOUR),
      // Quiet to the midnight that begins the day, from the one that ends it, and later.
      { ...event("before", MIDNIGHT - HOUR), quietTo: MIDNIGHT },
      { ...event("end", MIDNIGHT + DAY), quietFrom: MIDNIGHT + DAY },
      { ...event("after", MIDNIGHT + DAY), quietFrom: MIDNIGHT + DAY + 1 },
    ])
    expect(await readingsOf(store, PLACE - 1)).toEqual([
      [now, ["over", "today", "both", "before"]],
    ])
    expect(await readingsOf(store)).toEqual([
      [now, ["both", "tomorrow", "end"]],
    ])
    expect(await readingsOf(store, PLACE + 1)).toBeNull()
    expect(await store.read(NAME)).not.toBeNull()
  })

  it("adds a reading when the calendar says something else, and none when it says the same", async () => {
    const store = blobLike()
    const at = (hours: number): number => MIDNIGHT + hours * HOUR
    const cpi = event("cpi", at(13))
    await keepNewsDays(store, at(-6), [cpi])
    await keepNewsDays(store, at(0), [cpi])
    expect(await readingsOf(store)).toEqual([[at(-6), ["cpi"]]])

    await keepNewsDays(store, at(6), [cpi, event("fed", at(19))])
    // The first one is over, so the calendar does not name it any more.
    await keepNewsDays(store, at(18), [event("fed", at(19))])
    // Another run began before that or in the same moment, and was slower.
    await keepNewsDays(store, at(17), [])
    await keepNewsDays(store, at(18), [])
    expect(await readingsOf(store)).toEqual([
      [at(-6), ["cpi"]],
      [at(6), ["cpi", "fed"]],
      [at(18), ["fed"]],
    ])
  })

  it("writes down that nothing is due", async () => {
    const store = blobLike()
    await keepNewsDays(store, MIDNIGHT - HOUR, [])
    expect(await readingsOf(store)).toEqual([[MIDNIGHT - HOUR, []]])
  })

  it("begins a damaged document anew", async () => {
    const store = blobLike()
    await store.write(NAME, "{")
    await keepNewsDays(store, MIDNIGHT + HOUR, [])
    expect(await readingsOf(store)).toEqual([[MIDNIGHT + HOUR, []]])
  })
})

describe("readQuietTimes", () => {
  it("goes by what the calendar said at each moment, and not by what it said later", async () => {
    const store = blobLike()
    const at = (hours: number): number => MIDNIGHT + hours * HOUR
    // At noon the first event moved by two hours, and another one came up.
    await keepNewsDays(store, at(-6), [event("cpi", at(13))])
    await keepNewsDays(store, at(12), [
      event("cpi", at(15)),
      event("talk", at(12)),
    ])
    const isQuiet = await readQuietTimes(store, PLACE)
    if (!isQuiet) throw new Error("The day was kept.")

    // Nobody knew of the talk five minutes before it.
    expect(isQuiet(at(12) - 1)).toBe(false)
    expect(isQuiet(at(12))).toBe(true)
    expect(isQuiet(at(12) + 30 * MINUTE)).toBe(false)
    // Its first time is quiet no more.
    expect(isQuiet(at(13))).toBe(false)
    expect(isQuiet(at(15) - 5 * MINUTE)).toBe(true)
    expect(isQuiet(at(15) - 5 * MINUTE - 1)).toBe(false)
    expect(isQuiet(at(0))).toBe(false)
  })

  it("knows a day in which the calendar said nothing new", async () => {
    const store = blobLike()
    await keepNewsDays(store, MIDNIGHT, [event("cpi", MIDNIGHT + HOUR)])
    const isQuiet = await readQuietTimes(store, PLACE)
    expect(isQuiet?.(MIDNIGHT)).toBe(false)
    expect(isQuiet?.(MIDNIGHT + HOUR)).toBe(true)
  })

  it("knows nothing of a day that has no document, a damaged one, or a first reading after it began", async () => {
    const store = blobLike()
    expect(await readQuietTimes(store, PLACE)).toBeNull()
    await store.write(NAME, "{")
    expect(await readQuietTimes(store, PLACE)).toBeNull()
    await keepNewsDays(store, MIDNIGHT + 1, [])
    expect(await readQuietTimes(store, PLACE)).toBeNull()
    // The day after it is known all the same.
    expect(await readQuietTimes(store, PLACE + 1)).not.toBeNull()
  })
})

describe("readKnownEvents", () => {
  const at = (hours: number): number => MIDNIGHT + hours * HOUR
  const known = ({ id, quietFrom, quietTo }: CalendarEvent) => ({
    id,
    quietFrom,
    quietTo,
  })
  const [cpi, fed, talk] = [
    event("cpi", at(13)),
    event("fed", at(19)),
    event("talk", at(12)),
  ]

  it("says since when the calendar had each event, and until when one that did not stay", async () => {
    const store = blobLike()
    await keepNewsDays(store, at(-6), [cpi, fed])
    await keepNewsDays(store, at(6), [cpi, fed, talk])
    // In its quiet time the office moved the first one, and the second was away for an hour.
    const moved = event("cpi", at(15))
    await keepNewsDays(store, cpi.ts, [moved])
    await keepNewsDays(store, cpi.ts + HOUR, [moved, fed])
    expect(await readKnownEvents(store, PLACE)).toEqual([
      { ...known(cpi), knownFrom: at(-6), knownTo: cpi.ts },
      { ...known(fed), knownFrom: at(-6), knownTo: cpi.ts },
      // It was over when the calendar did not name it any more.
      { ...known(talk), knownFrom: at(6) },
      { ...known(moved), knownFrom: cpi.ts },
      { ...known(fed), knownFrom: cpi.ts + HOUR },
    ])
  })

  it("is quiet in a test at the moments at which a bot was", async () => {
    const store = blobLike()
    // Quiet over the midnights at both ends. The second one is called off a day later.
    const night = { ...event("night", at(0)), quietTo: at(2) }
    const end = { ...event("end", at(24)), quietFrom: at(23), quietTo: at(26) }
    await keepNewsDays(store, at(-6), [night, cpi])
    await keepNewsDays(store, at(1), [cpi, talk, end])
    await keepNewsDays(store, at(12) + 10 * MINUTE, [fed, end])
    await keepNewsDays(store, at(18), [fed, end, cpi])
    await keepNewsDays(store, at(25), [])
    for (const place of [PLACE, PLACE + 1]) {
      const events = await readKnownEvents(store, place)
      const isQuiet = await readQuietTimes(store, place)
      if (!events || !isQuiet) throw new Error("The day was kept.")
      const moments = Array.from(
        { length: (24 * HOUR) / MINUTE },
        (_, i) => place * DAY + i * MINUTE
      )
      const quiet = moments.filter(isQuiet)
      expect(quiet.length).toBeGreaterThan(0)
      expect(moments.filter((ts) => wasQuiet(events, ts))).toEqual(quiet)
    }
    // Both days in one test: what the first one says of the last event ends with it.
    const both = (
      await Promise.all(
        [PLACE, PLACE + 1].map((place) => readKnownEvents(store, place))
      )
    ).flatMap((events) => events ?? [])
    expect(wasQuiet(both, at(25) - 1)).toBe(true)
    expect(wasQuiet(both, at(25))).toBe(false)
  })

  it("tells a day without news from one that nobody kept", async () => {
    const store = blobLike()
    await keepNewsDays(store, MIDNIGHT + 1, [cpi])
    expect(await readKnownEvents(store, PLACE)).toBeNull()
    expect(await readKnownEvents(store, PLACE + 1)).toEqual([])
    expect(await readKnownEvents(store, PLACE + 2)).toBeNull()
  })
})
