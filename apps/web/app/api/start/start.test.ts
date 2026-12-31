import type { CalendarEvent, SourceStatus } from "@ktrader/core"
import { learnedWith } from "@ktrader/core/learning/testing"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createStart } from "./start"
import type { StartSources } from "./start"

const MINUTE = 60_000
const HOUR = 60 * MINUTE

const status = (id: string, error: string | null = null): SourceStatus => ({
  id,
  label: id,
  okTs: error === null ? 1 : null,
  error,
})
const cpi: CalendarEvent = {
  id: "cpi",
  ts: 5,
  title: "Inflation",
  source: "BLS",
  url: null,
  impact: 3,
  topic: "inflation",
  quietFrom: 4,
  quietTo: 6,
  exact: true,
}

const LEARNED = learnedWith(0.2, 0.1, 0)
const NIGHTLY = {
  nights: { BTC: [{ ts: 0, hours: [1], minutes: [1], horizons: [] }] },
  learned: { KXBTC15M: LEARNED },
}

function setup(change: Partial<StartSources> = {}) {
  const sources = {
    history: vi.fn<StartSources["history"]>(() =>
      Promise.resolve({
        closes: [
          { ts: 60_000, close: 49973.290000000015, traded: true },
          { ts: 120_000, close: 50001.4999, traded: false, moved: 3e-7 },
        ],
        statuses: [status("bitstamp-history")],
      })
    ),
    calendar: vi.fn<StartSources["calendar"]>(() =>
      Promise.resolve({ events: [cpi], statuses: [status("bls-schedule")] })
    ),
    nightly: vi.fn<StartSources["nightly"]>(() => Promise.resolve(NIGHTLY)),
    learned: vi.fn<StartSources["learned"]>(() =>
      Promise.resolve({ KXBTC15M: LEARNED })
    ),
    settings: {},
    ...change,
  }
  return { sources, start: createStart(sources) }
}
const fails = () => Promise.reject(new Error("https://user:secret@store"))
const never = () => new Promise<never>(() => undefined)

/** A promise that a test settles by hand, at the moment it chooses. */
function byHand<T>() {
  const settle: {
    resolve: (value: T) => void
    reject: (reason: Error) => void
  } = { resolve: () => undefined, reject: () => undefined }
  const promise = new Promise<T>((resolve, reject) => {
    settle.resolve = resolve
    settle.reject = reject
  })
  return { promise, ...settle }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("createStart", () => {
  it("puts all parts together", async () => {
    const { start } = setup()
    expect(await start(0)).toEqual({
      closes: [
        { ts: 60_000, close: 49973.29 },
        { ts: 120_000, close: 50001.5, moved: 3e-7 },
      ],
      events: [cpi],
      nightly: NIGHTLY,
      learned: { KXBTC15M: LEARNED },
      settings: {
        KALSHI_API_KEY_ID: false,
        KALSHI_PRIVATE_KEY: false,
        DATABASE_URL: false,
        BLOB_STORE_ID: false,
        BLOB_READ_WRITE_TOKEN: false,
        DOCUMENTS_BUCKET: false,
        CRON_SECRET: false,
      },
      sources: [
        status("bitstamp-history"),
        status("bls-schedule"),
        expect.objectContaining({ id: "nightly", okTs: 0, error: null }),
        expect.objectContaining({ id: "learned", okTs: 0, error: null }),
      ],
    })
    expect(vi.getTimerCount()).toBe(0)
  })

  it("tells the names of settings and never their values", async () => {
    const { start } = setup({
      settings: {
        KALSHI_API_KEY_ID: "the-id",
        KALSHI_PRIVATE_KEY: "the-key",
        DATABASE_URL: "  ",
        KALSHI_TRADE_API_KEY_ID: "the-trade-id",
      },
    })
    const answer = await start(0)
    expect(answer.settings).toMatchObject({
      KALSHI_API_KEY_ID: true,
      KALSHI_PRIVATE_KEY: true,
      DATABASE_URL: false,
    })
    // What only the bot uses is not even mentioned.
    expect(JSON.stringify(answer)).not.toMatch(/the-|TRADE/)
  })

  it.each([
    ["history", "closes"],
    ["calendar", "events"],
    ["nightly", "nightly"],
    ["learned", "learned"],
  ] as const)("does without the %s", async (source, field) => {
    const everything = Object.keys(await setup().start(0))
    const { start } = setup({ [source]: fails })
    const answer = await start(0)
    expect(Object.keys(answer)).toEqual(
      everything.filter((name) => name !== field)
    )
    expect(answer.sources).toHaveLength(4)
    expect(answer.sources).toContainEqual(
      expect.objectContaining({
        id: source,
        okTs: null,
        error: "Could not be loaded.",
      })
    )
    expect(JSON.stringify(answer)).not.toContain("secret")
  })

  it("answers in time when a source hangs", async () => {
    const { start } = setup({ learned: never, calendar: never })
    const answer = start(0)
    await vi.advanceTimersByTimeAsync(10_000)
    const { closes, sources } = await answer
    expect(closes).toHaveLength(2)
    expect(sources.map(({ error }) => error)).toEqual([
      null,
      "No answer within 10 seconds.",
      null,
      "No answer within 10 seconds.",
    ])
  })

  it("leaves out a history that nobody could give, with the reason", async () => {
    const statuses = [status("bitstamp-history", "The connection failed.")]
    const { start } = setup({
      history: () => Promise.resolve({ closes: [], statuses }),
    })
    const answer = await start(0)
    expect(answer).not.toHaveProperty("closes")
    expect(answer.sources).toContainEqual(statuses[0])
  })

  it("says so when nothing has been learned yet", async () => {
    const { start } = setup({ learned: () => Promise.resolve({}) })
    const { learned, sources } = await start(0)
    expect(learned).toEqual({})
    expect(sources.at(-1)?.error).toMatch(/nothing has been learned yet/i)
  })

  it("says so when there are no nightly numbers yet", async () => {
    const none = { nights: {}, learned: {} }
    const { start } = setup({ nightly: () => Promise.resolve(none) })
    const { nightly, sources } = await start(0)
    expect(nightly).toEqual(none)
    expect(sources.find(({ id }) => id === "nightly")?.error).toMatch(
      /no nightly numbers yet/
    )
  })

  describe("what it remembers", () => {
    it("reads the history once a minute, for everyone who asks", async () => {
      const { sources, start } = setup()
      await Promise.all([start(0), start(10), start(20)])
      await start(MINUTE - 1)
      expect(sources.history).toHaveBeenCalledTimes(1)
      await start(MINUTE)
      expect(sources.history).toHaveBeenCalledTimes(2)
    })

    it("asks again soon when there was no history", async () => {
      const history = vi.fn(() => Promise.resolve({ closes: [], statuses: [] }))
      const { start } = setup({ history })
      await start(0)
      await start(4_000)
      expect(history).toHaveBeenCalledTimes(1)
      await start(5_000)
      expect(history).toHaveBeenCalledTimes(2)
    })

    it("reads the calendar a few times a day, and after a failure within the hour", async () => {
      const { sources, start } = setup()
      await start(0)
      await start(6 * HOUR - 1)
      expect(sources.calendar).toHaveBeenCalledTimes(1)
      await start(6 * HOUR)
      expect(sources.calendar).toHaveBeenCalledTimes(2)

      const calendar = vi.fn(() =>
        Promise.resolve({ events: [cpi], statuses: [status("bls", "Broken.")] })
      )
      const partial = setup({ calendar })
      expect((await partial.start(0)).events).toEqual([cpi])
      await partial.start(HOUR - 1)
      expect(calendar).toHaveBeenCalledTimes(1)
      await partial.start(HOUR)
      expect(calendar).toHaveBeenCalledTimes(2)
    })

    it("uses what arrived too late the next time", async () => {
      const slow = new Promise<{
        events: CalendarEvent[]
        statuses: SourceStatus[]
      }>((resolve) => {
        const answer = { events: [cpi], statuses: [status("bls-schedule")] }
        setTimeout(() => resolve(answer), 12_000)
      })
      const calendar = vi.fn(() => slow)
      const { start } = setup({ calendar })
      const first = start(0)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await first).not.toHaveProperty("events")
      expect((await start(15_000)).events).toEqual([cpi])
      expect(calendar).toHaveBeenCalledTimes(1)
    })

    it("gives up on a load that never ends, and lets no late answer of it count", async () => {
      const slow = byHand<{
        events: CalendarEvent[]
        statuses: SourceStatus[]
      }>()
      const late = { ...cpi, id: "late" }
      const calendar = vi
        .fn<StartSources["calendar"]>()
        .mockReturnValueOnce(slow.promise)
        .mockResolvedValue({ events: [cpi], statuses: [status("bls")] })
      const { start } = setup({ calendar })
      const first = start(0)
      const second = start(19_999)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await first).not.toHaveProperty("events")
      expect(await second).not.toHaveProperty("events")
      expect(calendar).toHaveBeenCalledTimes(1)

      expect((await start(20_000)).events).toEqual([cpi])
      expect(calendar).toHaveBeenCalledTimes(2)
      slow.resolve({ events: [late], statuses: [status("bls", "Broken.")] })
      await vi.advanceTimersByTimeAsync(0)
      // Neither its events nor its shorter time to live.
      expect((await start(20_000 + HOUR)).events).toEqual([cpi])
      expect(calendar).toHaveBeenCalledTimes(2)
    })

    it("lets a late failure of a load it gave up on change nothing", async () => {
      const slow = byHand<never>()
      const calendar = vi
        .fn<StartSources["calendar"]>()
        .mockReturnValueOnce(slow.promise)
        .mockResolvedValue({ events: [cpi], statuses: [status("bls")] })
      const { start } = setup({ calendar })
      void start(0)
      await start(20_000)
      slow.reject(new Error("too late"))
      await vi.advanceTimersByTimeAsync(0)
      expect((await start(20_001)).events).toEqual([cpi])
      expect(calendar).toHaveBeenCalledTimes(2)
    })

    it("forgets a failure at once", async () => {
      const calendar = vi
        .fn<StartSources["calendar"]>()
        .mockRejectedValueOnce(new Error("no"))
        .mockResolvedValue({ events: [cpi], statuses: [] })
      const { start } = setup({ calendar })
      expect(await start(0)).not.toHaveProperty("events")
      expect((await start(1)).events).toEqual([cpi])
    })
  })
})
