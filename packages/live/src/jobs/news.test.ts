import type { CalendarEvent, NewsItem, SourceStatus } from "@ktrader/core"
import { memoryStore, readMinutes } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { loadCalendar } from "@ktrader/feeds/calendar/load"
import { pollNews } from "@ktrader/feeds/news/poll"
import type { NewsState } from "@ktrader/feeds/news/poll"
import { describe, expect, it } from "vitest"

import type { Clock } from "../clock"
import { systemClock } from "../clock"
import { keepNewsDays, newsDayDocument, readQuietTimes } from "../news-days"
import { keepDayFromCopy, readNewsDocument, runNews } from "./news"
import type { NewsRequest } from "./news"
import { blobLike } from "./testing/market"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NOW = Date.UTC(2026, 11, 28, 17, 5)

const clockAt = (now: number): Clock => ({ ...systemClock, now: () => now })

const item = (id: string, ts: number, seenTs = ts): NewsItem => ({
  id,
  ts,
  seenTs,
  source: "Federal Reserve",
  title: `Headline ${id}`,
  url: `https://example.test/${id}`,
  impact: 2,
  topics: ["rates"],
})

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

const ok = (id: string, okTs: number): SourceStatus => ({
  id,
  label: id,
  okTs,
  error: null,
})

/** One source that has the given headlines, and an office with the given dates. */
function sources(
  items: () => NewsItem[],
  events: () => CalendarEvent[],
  calendarError: () => string | null = () => null
) {
  const asked = { news: 0, calendar: 0, events: [] as CalendarEvent[][] }
  const request: Pick<NewsRequest, "pollNews" | "loadCalendar"> = {
    pollNews(_state, { now, events: known }) {
      asked.news += 1
      asked.events.push([...known])
      const state: NewsState = {
        fed: {
          items: items(),
          okTs: now,
          error: null,
          failures: 0,
          nextTs: now + MINUTE,
          etag: null,
          lastModified: null,
        },
      }
      return Promise.resolve({
        items: items(),
        statuses: [ok("fed", now)],
        state,
      })
    },
    loadCalendar({ now }) {
      asked.calendar += 1
      return Promise.resolve({
        events: events(),
        statuses: [{ ...ok("bls", now), error: calendarError() }],
      })
    },
  }
  return { asked, request }
}

const at = (now: number) => ({ clock: clockAt(now), deadline: now + MINUTE })

describe("runNews", () => {
  it("keeps headlines, dates and how the sources are doing in one document", async () => {
    const store = blobLike()
    const headlines = [item("b", NOW - MINUTE), item("a", NOW - HOUR)]
    const dates = [event("cpi", NOW + HOUR), event("old", NOW - 2 * HOUR)]
    const { request, asked } = sources(
      () => headlines,
      () => dates
    )
    expect(await readNewsDocument(store)).toBeNull()

    const report = await runNews({ store, ...at(NOW), ...request })
    expect(report).toMatchObject({
      job: "news",
      startedTs: NOW,
      missing: [],
      left: null,
      did: {
        newItems: 2,
        items: 2,
        events: 1,
        calendarRead: true,
        failing: [],
        saved: true,
        problem: null,
      },
    })
    // An event whose quiet time is over is no longer news.
    expect(await readNewsDocument(store)).toEqual({
      ts: NOW,
      events: [dates[0]],
      items: headlines,
      sources: [ok("bls", NOW), ok("fed", NOW)],
    })
    // The reader was told about the calendar, so it can ask an office sooner after its release.
    expect(asked.events).toEqual([[dates[0]]])
    // New headlines also go to the journal, on their way to the database.
    expect((await readMinutes(store, NOW, NOW)).news).toEqual(headlines)
  })

  it("asks the offices for their dates a few times a day only", async () => {
    const store = blobLike()
    let failing: string | null = null
    const { request, asked } = sources(
      () => [],
      () => [event("cpi", NOW + 9 * HOUR)],
      () => failing
    )
    for (let minute = 0; minute <= 6 * 60; minute++)
      await runNews({ store, ...at(NOW + minute * MINUTE), ...request })
    expect(asked.news).toBe(361)
    expect(asked.calendar).toBe(2)

    // After an office did not answer, an hour is long enough to wait.
    failing = "The office did not answer."
    const later = NOW + 12 * HOUR
    for (let minute = 0; minute <= 2 * 60; minute++)
      await runNews({ store, ...at(later + minute * MINUTE), ...request })
    expect(asked.calendar).toBe(2 + 3)
    expect((await readNewsDocument(store))?.sources[0]).toMatchObject({
      id: "bls",
      error: "The office did not answer.",
    })
  })

  it("keeps what the calendar says of today and tomorrow whenever it asked the offices", async () => {
    const store = blobLike()
    const today = Math.floor(NOW / (24 * HOUR))
    let due = [event("cpi", NOW + 9 * HOUR)]
    const { request } = sources(
      () => [],
      () => due
    )
    const readings = async (place: number) =>
      (await newsDayDocument(place).load(store)).value?.readings.map(
        ({ ts, events }) => [ts, events.map(({ id }) => id)]
      )
    await runNews({ store, ...at(NOW), ...request })
    // The event is at five past two of the night that follows.
    expect(await readings(today)).toEqual([[NOW, []]])
    expect(await readings(today + 1)).toEqual([[NOW, ["cpi"]]])

    // Nobody asked the offices an hour later, so nothing is known of a change.
    due = []
    await runNews({ store, ...at(NOW + HOUR), ...request })
    expect(await readings(today + 1)).toEqual([[NOW, ["cpi"]]])
    await runNews({ store, ...at(NOW + 6 * HOUR), ...request })
    expect(await readings(today + 1)).toEqual([
      [NOW, ["cpi"]],
      [NOW + 6 * HOUR, []],
    ])
    expect(await readQuietTimes(store, today + 1)).not.toBeNull()
  })

  it("knows a day that began before the offices were asked again, by the reading that held at its midnight", async () => {
    const DAY = 24 * HOUR
    const midnight = Date.UTC(2026, 11, 31)
    const [eve, asksAgain] = [midnight - 5 * HOUR, midnight + HOUR]
    const early = event("early", midnight + 30 * MINUTE)
    const { request } = sources(
      () => [],
      () => [early]
    )
    const isKnown = async (store: DocumentStore, ts: number) =>
      (await readQuietTimes(store, ts / DAY)) !== null

    // As on 30 December 2026: what the job remembered was read before anybody kept the days.
    const store = blobLike()
    await runNews({ store, ...at(eve), ...request })
    for (const day of ["2026-12-30", "2026-12-31"])
      await store.remove([`news/days/${day}.json`])
    await runNews({ store, ...at(asksAgain), ...request })
    const isQuiet = await readQuietTimes(store, midnight / DAY)
    expect(isQuiet?.(early.ts)).toBe(true)
    expect(isQuiet?.(midnight)).toBe(false)

    // The job stood still over two midnights, and the bots went by its last reading.
    const still = blobLike()
    await runNews({ store: still, ...at(eve), ...request })
    await runNews({ store: still, ...at(asksAgain + DAY), ...request })
    expect(await isKnown(still, midnight + DAY)).toBe(true)

    // A reading says nothing of days that it does not reach.
    const long = blobLike()
    await runNews({ store: long, ...at(eve), ...request })
    await runNews({ store: long, ...at(asksAgain + 20 * DAY), ...request })
    expect(await isKnown(long, midnight + 5 * DAY)).toBe(true)
    expect(await isKnown(long, midnight + 20 * DAY)).toBe(false)
  })

  it("takes the calendar of a past day from a copy only when that says what held at its midnight", async () => {
    const DAY = 24 * HOUR
    const midnight = Date.UTC(2026, 11, 31)
    const place = midnight / DAY
    const early = event("early", midnight + 30 * MINUTE)
    const { request } = sources(
      () => [],
      () => [early]
    )
    const copyAt = async (...moments: number[]) => {
      const source = blobLike()
      for (const ts of moments)
        await runNews({
          store: source,
          ...at(ts),
          ...request,
          pollNews: () =>
            Promise.resolve({
              items: [],
              statuses: [ok("fed", ts)],
              state: {
                fed: {
                  items: [],
                  okTs: ts,
                  error: null,
                  failures: 0,
                  nextTs: ts,
                  etag: null,
                  lastModified: null,
                },
              },
            }),
        })
      const saved = await source.read("jobs/news.json")
      return JSON.parse(new TextDecoder().decode(saved?.body)) as unknown
    }
    const good = await copyAt(midnight - 5 * HOUR, midnight + 30 * MINUTE)
    const store = blobLike()
    expect(await keepDayFromCopy(store, place, good)).not.toBeNull()
    await keepNewsDays(store, midnight + HOUR, [])
    for (const bad of [
      {},
      await copyAt(midnight - 5 * HOUR),
      await copyAt(midnight + MINUTE),
    ])
      expect(await keepDayFromCopy(store, place, bad)).not.toBeNull()
    expect(await readQuietTimes(store, place)).toBeNull()

    expect(await keepDayFromCopy(store, place, good)).toBeNull()
    const isQuiet = await readQuietTimes(store, place)
    expect(isQuiet?.(early.ts)).toBe(true)
    const { value } = await newsDayDocument(place).load(store)
    expect(value?.readings.map(({ ts }) => ts)).toEqual([
      midnight - 5 * HOUR,
      midnight + HOUR,
    ])
  })

  it("never files a reading under the moment of another when a day could not be kept", async () => {
    const plain = blobLike()
    let due = [event("cpi", NOW + 9 * HOUR)]
    const { request } = sources(
      () => [],
      () => due
    )
    const refusing: DocumentStore = {
      ...plain,
      compareAndSwap: (name, ...rest) =>
        name.startsWith("news/days/")
          ? Promise.reject(new Error("The store refused."))
          : plain.compareAndSwap(name, ...rest),
    }
    await runNews({ store: plain, ...at(NOW), ...request })
    due = []
    const second = NOW + 6 * HOUR
    await runNews({ store: refusing, ...at(second), ...request })
    await runNews({ store: plain, ...at(second + MINUTE), ...request })
    const tomorrow = Math.floor(NOW / (24 * HOUR)) + 1
    const { value } = await newsDayDocument(tomorrow).load(plain)
    expect(
      value?.readings.map(({ ts, events }) => [ts, events.length])
    ).toEqual([
      [NOW, 1],
      [second + MINUTE, 0],
    ])
  })

  it("saves the news that a bot goes by also when it could not keep the days, says so, and asks the offices again", async () => {
    const plain = blobLike()
    const cpi = event("cpi", NOW + HOUR)
    const { request, asked } = sources(
      () => [],
      () => [cpi]
    )
    const refusing: DocumentStore = {
      ...plain,
      compareAndSwap: (name, ...rest) =>
        name.startsWith("news/days/")
          ? Promise.reject(new Error("The store refused."))
          : plain.compareAndSwap(name, ...rest),
    }
    const first = await runNews({ store: refusing, ...at(NOW), ...request })
    expect(first.failed).toBe(
      "What the calendar says of today and tomorrow was not kept. The store refused."
    )
    expect(first.did.saved).toBe(true)
    expect((await readNewsDocument(plain))?.events).toEqual([cpi])

    const next = { store: plain, ...at(NOW + MINUTE), ...request }
    expect((await runNews(next)).failed).toBeUndefined()
    expect(asked.calendar).toBe(2)
    const tomorrow = Math.floor(NOW / (24 * HOUR)) + 1
    expect(await readQuietTimes(plain, tomorrow)).not.toBeNull()
    await runNews({ store: plain, ...at(NOW + 2 * MINUTE), ...request })
    expect(asked.calendar).toBe(2)
  })

  it("writes a headline into the journal once", async () => {
    const store = blobLike()
    let headlines = [item("a", NOW - HOUR)]
    const { request } = sources(
      () => headlines,
      () => []
    )
    await runNews({ store, ...at(NOW), ...request })
    headlines = [item("b", NOW + MINUTE), ...headlines]
    const report = await runNews({ store, ...at(NOW + MINUTE), ...request })
    expect(report.did).toMatchObject({ newItems: 1, items: 2 })
    expect((await readMinutes(store, NOW + MINUTE, NOW + MINUTE)).news).toEqual(
      [headlines[0]]
    )
    expect((await readNewsDocument(store))?.items).toEqual(headlines)
  })

  it("writes nothing when nothing has changed", async () => {
    const store = blobLike()
    const fixed: NewsRequest["pollNews"] = () =>
      Promise.resolve({ items: [], statuses: [ok("fed", NOW)], state: {} })
    const { request } = sources(
      () => [],
      () => []
    )
    await runNews({ store, ...at(NOW), ...request, pollNews: fixed })
    const names = ["news/latest.json", "jobs/news.json"]
    const versions = () =>
      Promise.all(names.map(async (name) => (await store.read(name))?.etag))
    const before = await versions()
    const report = await runNews({
      store,
      ...at(NOW + MINUTE),
      ...request,
      pollNews: fixed,
    })
    expect(report.did.saved).toBe(false)
    expect(await versions()).toEqual(before)
    expect((await readNewsDocument(store))?.ts).toBe(NOW)
  })

  it("lets one of two runs at the same time write", async () => {
    const store = blobLike()
    const { request } = sources(
      () => [item("a", NOW - HOUR)],
      () => []
    )
    const reports = await Promise.all([
      runNews({ store, ...at(NOW), ...request }),
      runNews({ store, ...at(NOW), ...request }),
    ])
    expect(reports.map(({ did }) => did.saved).sort()).toEqual([false, true])
    expect((await readMinutes(store, NOW, NOW)).news).toHaveLength(1)
    expect((await readNewsDocument(store))?.items).toHaveLength(1)
  })

  it("answers when a source throws, and tries again the next time", async () => {
    const store = blobLike()
    const { request } = sources(
      () => [],
      () => []
    )
    const report = await runNews({
      store,
      ...at(NOW),
      ...request,
      pollNews: () => Promise.reject(new Error("No network.")),
    })
    expect(report.did.problem).toBe("No network.")
    expect(report.failed).toBe("No news was saved. No network.")
    expect(report.left).toBe(
      "The news could not be read. The next run tries again."
    )
    expect(await readNewsDocument(store)).toBeNull()
    expect(
      (await runNews({ store, ...at(NOW + MINUTE), ...request })).did.saved
    ).toBe(true)
  })

  it("has failed when the store refuses", async () => {
    const { request } = sources(
      () => [item("a", NOW - HOUR)],
      () => []
    )
    const refuse = () => Promise.reject(new Error("The store refused."))
    const good = await runNews({ store: blobLike(), ...at(NOW), ...request })
    expect(good.failed).toBeUndefined()
    const broken: DocumentStore[] = [
      { ...blobLike(), read: refuse },
      { ...blobLike(), compareAndSwap: refuse },
    ]
    for (const store of broken) {
      const report = await runNews({ store, ...at(NOW), ...request })
      expect(report.failed).toBe("No news was saved. The store refused.")
      expect(report.did.saved).toBe(false)
    }
  })

  it("has failed while no source of headlines can be read", async () => {
    const store = blobLike()
    const { request } = sources(
      () => [],
      () => []
    )
    const away = (id: string): SourceStatus => ({
      ...ok(id, NOW - HOUR),
      error: "It did not answer.",
    })
    const unasked: SourceStatus = { ...ok("cftc", NOW), okTs: null }
    const run = (minute: number, statuses: SourceStatus[]) =>
      runNews({
        store,
        ...at(NOW + minute * MINUTE),
        ...request,
        pollNews: () => Promise.resolve({ items: [], statuses, state: {} }),
      })

    // The office's dates came in. They are no headlines.
    const cutOff = [away("fed"), away("bea"), unasked]
    const first = await run(0, cutOff)
    expect(first.failed).toBe("No source of headlines could be read.")
    expect(first.did).toMatchObject({ saved: true, problem: null })
    // Nothing is new a minute later, and it is no better for that.
    const second = await run(1, cutOff)
    expect(second.did.saved).toBe(false)
    expect(second.failed).toBe("No source of headlines could be read.")

    // One that answers is enough.
    const back = await run(2, [away("fed"), ok("bea", NOW), unasked])
    expect(back.failed).toBeUndefined()
    expect(back.did.failing).toEqual(["fed"])
  })

  it("says when there is no file storage", async () => {
    const { request } = sources(
      () => [],
      () => []
    )
    const report = await runNews({
      store: memoryStore(),
      ...at(NOW),
      ...request,
    })
    expect(report.missing).toEqual(["file_storage"])
    expect(report.did.saved).toBe(true)
  })

  it("stores what the real readers return when nothing can be reached", async () => {
    const store = blobLike()
    const offline = () => Promise.reject(new Error("No network."))
    const request: NewsRequest = {
      store,
      ...at(NOW),
      pollNews: (state, options) =>
        pollNews(state, { ...options, fetch: offline }),
      loadCalendar: (options) => loadCalendar({ ...options, fetch: offline }),
    }
    const first = await runNews(request)
    expect(first.did).toMatchObject({ saved: true, problem: null, items: 0 })
    expect(first.did.failing.length).toBeGreaterThan(0)
    expect(first.failed).toBe("No source of headlines could be read.")
    const saved = await readNewsDocument(store)
    // The calendar knows the dates that are set long in advance.
    expect(saved?.events.length).toBeGreaterThan(0)
    // One question per site at a time, so some sources have not been asked yet.
    expect(saved?.sources.length).toBeGreaterThan(first.did.failing.length)

    // What the reader remembers can be read back and used for the next run.
    const second = await runNews({ ...request, ...at(NOW + 5 * MINUTE) })
    expect(second.did).toMatchObject({ problem: null, calendarRead: false })
  })
})
