import { memoryStore } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { loadCalendar } from "@ktrader/feeds/calendar/load"
import { pollNews } from "@ktrader/feeds/news/poll"
import { systemClock } from "@ktrader/live/clock"
import { runNews } from "@ktrader/live/jobs/news"
import { describe, expect, it } from "vitest"

import { missingSettings } from "../../lib/setup"

import { newsNotice, readNews } from "./load"
import { nextRelease } from "./schedule"

/** A Monday in winter, five minutes after noon in New York. */
const NOW = Date.UTC(2026, 11, 28, 17, 5)
const SECOND = 1_000
const offline = (): Promise<Response> =>
  Promise.reject(new Error("This machine has no network."))

/** The news job as the timer runs it, on a machine without a network. */
async function runJob(store: DocumentStore, now: number): Promise<void> {
  const report = await runNews({
    store,
    clock: { ...systemClock, now: () => now },
    deadline: now + 60 * SECOND,
    pollNews: (state, options) =>
      pollNews(state, { ...options, fetch: offline }),
    loadCalendar: (options) => loadCalendar({ ...options, fetch: offline }),
  })
  expect(report.job).toBe("news")
}

describe("what the News page reads", () => {
  it("is empty before the job has run, and says so instead of failing", async () => {
    expect(await readNews(memoryStore())).toEqual({ state: "empty" })
  })

  it("is what the job stored: the dates that are fixed in advance, and every source", async () => {
    const store = memoryStore()
    await runJob(store, NOW)
    const reading = await readNews(store)
    if (reading.state !== "ready") throw new Error(reading.state)
    const { events, items, sources } = reading.page
    // Without a network no headline arrives, and every source says why.
    expect(items).toEqual([])
    expect(sources.length).toBeGreaterThan(0)
    for (const source of sources) expect(source.label).not.toBe("")
    // The calendar is soonest first, and nothing in it is over.
    expect(events.length).toBeGreaterThan(0)
    const times = events.map(({ ts }) => ts)
    expect(times).toEqual([...times].sort((a, b) => a - b))
    for (const { quietTo } of events) expect(quietTo).toBeGreaterThan(NOW)
    expect(nextRelease(events, NOW)).toBe(
      events.find(({ ts }) => ts > NOW) ?? null
    )
  })

  it("crosses to the browser as plain data", async () => {
    const store = memoryStore()
    await runJob(store, NOW)
    const reading = await readNews(store)
    expect(JSON.parse(JSON.stringify(reading))).toEqual(reading)
  })

  it("says that storage did not answer when it does not", async () => {
    const down: DocumentStore = {
      ...memoryStore(),
      read: () => Promise.reject(new Error("fetch failed")),
    }
    expect(await readNews(down)).toEqual({ state: "unreachable" })
  })

  it("says that what is stored cannot be read when it is damaged", async () => {
    const store = memoryStore()
    await store.write("news/latest.json", "{ not json")
    expect(await readNews(store)).not.toMatchObject({ state: "ready" })
    await store.write("news/latest.json", JSON.stringify({ ts: NOW }))
    expect(await readNews(store)).not.toMatchObject({ state: "ready" })
  })
})

describe("the words in place of the news", () => {
  const missing = (settings: Partial<Record<string, string>>) =>
    missingSettings(settings, ["storage", "jobs"])
  const said = (settings: Partial<Record<string, string>>) =>
    newsNotice("empty", missing(settings)).description

  it("names the first thing to do, in the order it has to be done", () => {
    expect(said({})).toBe(
      "Headlines and scheduled releases are kept in file storage, and this server has none. Set DOCUMENTS_BUCKET on the server and restart it."
    )
    expect(said({ CRON_SECRET: "x" })).toBe(said({}))
    expect(said({ BLOB_STORE_ID: "store" })).toBe(
      "A scheduled job collects headlines and scheduled releases, and it is switched off here. Set CRON_SECRET, then deploy again."
    )
    expect(said({ BLOB_READ_WRITE_TOKEN: "token" })).toBe(
      said({ BLOB_STORE_ID: "store" })
    )
  })

  it("asks for a minute when everything is set and nothing is written yet", () => {
    expect(said({ BLOB_STORE_ID: "store", CRON_SECRET: "x" })).toBe(
      "A scheduled job collects headlines and scheduled releases every minute. It has not written any yet. Reload this page in a minute."
    )
  })

  it("blames storage that does not answer, whatever is set", () => {
    const everything = { BLOB_STORE_ID: "store", CRON_SECRET: "x" }
    for (const settings of [{}, everything])
      expect(newsNotice("unreachable", missing(settings))).toEqual({
        title: "News could not be read",
        description:
          "File storage did not answer. Reload this page in a moment. Calls and live prices do not depend on it.",
      })
  })

  it("tells nothing but names: no setting's value is ever in the words", () => {
    const secret = "s3cret-value"
    const words = JSON.stringify([
      newsNotice("empty", missing({ CRON_SECRET: secret })),
      newsNotice("empty", missing({ BLOB_STORE_ID: secret })),
    ])
    expect(words).not.toContain(secret)
  })
})
