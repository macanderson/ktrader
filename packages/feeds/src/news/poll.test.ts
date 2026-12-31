import type { NewsItem } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { toEvent, type EventKind } from "../calendar/event"
import { SourceError } from "../http"
import { pollNews, type NewsState, type PollOptions } from "./poll"
import type { NewsSource } from "./sources"

const NOW = Date.UTC(2026, 11, 28, 15)
const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE

/** A source whose answers look like "id@minutes ago@title", one a line. */
function source(id: string, extra: Partial<NewsSource> = {}): NewsSource {
  return {
    id,
    label: `Source ${id}`,
    url: `https://${id}.example.com/feed`,
    everyMs: 5 * MINUTE,
    read: (body, now) => {
      if (body === "broken") throw new SourceError("Not a feed.")
      return body.split("\n").flatMap((line): NewsItem[] => {
        const [name, age, title] = line.split("@")
        if (!name || !age || !title) return []
        return [
          {
            id: name,
            ts: now - Number(age) * MINUTE,
            seenTs: now,
            source: id,
            title,
            url: `https://${id}.example.com/${name}`,
            impact: 1,
            topics: ["market"],
          },
        ]
      })
    },
    ...extra,
  }
}

type Reply =
  | string
  | number
  | { status?: number; body?: string; headers: Record<string, string> }

/** Answers from a table that a test can change, and notes who was asked for what. */
function web(replies: Record<string, Reply>) {
  const calls: { id: string; headers: Record<string, string> }[] = []
  const fetch = (url: string, init?: RequestInit) => {
    const id = new URL(url).host.split(".")[0] ?? ""
    calls.push({ id, headers: init?.headers as Record<string, string> })
    const reply = replies[id] ?? 404
    if (typeof reply === "string") return Promise.resolve(new Response(reply))
    if (typeof reply === "number")
      return Promise.resolve(new Response(null, { status: reply }))
    const { status = 200, body = null, headers } = reply
    return Promise.resolve(new Response(body, { status, headers }))
  }
  return {
    fetch,
    replies,
    calls,
    /** Who was asked since the last time we looked. */
    asked: () => calls.splice(0).map(({ id }) => id),
  }
}

/** Polls again and again, handing the state on as JSON the way a server would. */
function reader(options: Omit<PollOptions, "now">) {
  let state: NewsState = {}
  return async (now: number, more: Partial<PollOptions> = {}) => {
    const poll = await pollNews(state, { ...options, now, ...more })
    state = JSON.parse(JSON.stringify(poll.state)) as NewsState
    return poll
  }
}

const titles = ({ items }: { items: NewsItem[] }) =>
  items.map(({ title }) => title)

describe("pollNews", () => {
  it("lists news from every source, newest first", async () => {
    const { fetch } = web({ a: "1@30@Older\n2@10@Newer", b: "1@20@Middle" })
    const poll = reader({ fetch, sources: [source("a"), source("b")] })
    const result = await poll(NOW)
    expect(titles(result)).toEqual(["Newer", "Middle", "Older"])
    // Both sources call one of their items "1".
    expect(new Set(result.items.map(({ id }) => id)).size).toBe(3)
    expect(result.statuses).toEqual([
      { id: "a", label: "Source a", okTs: NOW, error: null },
      { id: "b", label: "Source b", okTs: NOW, error: null },
    ])
  })

  it("asks a source again only when it is due", async () => {
    const { fetch, asked } = web({ a: "1@1@A", b: "1@1@B" })
    const slow = source("b", { everyMs: HOUR })
    const poll = reader({ fetch, sources: [source("a"), slow] })
    await poll(NOW)
    expect(asked()).toEqual(["a", "b"])
    const early = await poll(NOW + 4 * MINUTE)
    expect(asked()).toEqual([])
    expect(titles(early)).toEqual(["A", "B"])
    await poll(NOW + 5 * MINUTE)
    expect(asked()).toEqual(["a"])
  })

  it("asks one thing at a time of each site, the longest waiting first", async () => {
    const urls = ["one", "two", "three"].map((name) =>
      source(name, { url: `https://shared.example.com/${name}` })
    )
    const seen: string[] = []
    const fetch = (url: string) => {
      seen.push(new URL(url).pathname)
      return Promise.resolve(new Response(""))
    }
    const poll = reader({ fetch, sources: urls })
    // The first one is due again every time.
    for (let step = 0; step < 4; step++) await poll(NOW + step * 5 * MINUTE)
    expect(seen).toEqual(["/one", "/two", "/three", "/one"])
  })

  it("keeps the first time it saw an item", async () => {
    const { fetch, replies } = web({ a: "1@10@Before" })
    const poll = reader({ fetch, sources: [source("a")] })
    await poll(NOW)
    replies.a = "1@0@After\n2@0@Second"
    const later = NOW + 5 * MINUTE
    const { items } = await poll(later)
    expect(items).toMatchObject([
      { title: "Second", ts: later, seenTs: later },
      { title: "After", ts: NOW - 10 * MINUTE, seenTs: NOW },
    ])
  })

  it("keeps items that a source no longer lists for two days", async () => {
    const { fetch, replies } = web({ a: "1@60@First" })
    const poll = reader({ fetch, sources: [source("a")] })
    await poll(NOW)
    replies.a = ""
    expect(titles(await poll(NOW + 46 * HOUR))).toEqual(["First"])
    expect(titles(await poll(NOW + 48 * HOUR))).toEqual([])
  })

  it("leaves out what was old when it first saw it", async () => {
    const { fetch } = web({ a: `1@${3 * 24 * 60}@Last week\n2@1@Today` })
    const poll = reader({ fetch, sources: [source("a")] })
    expect(titles(await poll(NOW))).toEqual(["Today"])
  })

  it("counts the same headline from two publishers once", async () => {
    const { fetch } = web({ a: "1@5@Fed cuts, again", b: "1@9@FED CUTS AGAIN" })
    const poll = reader({ fetch, sources: [source("a"), source("b")] })
    const { items } = await poll(NOW)
    expect(items).toMatchObject([{ source: "b" }])
  })

  it("takes the same headline half a day later for a new story", async () => {
    const at = async (hours: number) => {
      const { fetch } = web({
        a: "1@0@Bitcoin falls",
        b: `1@${hours * 60}@Bitcoin falls`,
      })
      const poll = reader({ fetch, sources: [source("a"), source("b")] })
      return titles(await poll(NOW)).length
    }
    expect(await at(11)).toBe(1)
    expect(await at(12)).toBe(2)
  })

  it("hands over at most 200 items", async () => {
    const lines = Array.from({ length: 300 }, (_, n) => `${n}@${n}@Story ${n}`)
    const { fetch } = web({ a: lines.join("\n") })
    const { items } = await reader({ fetch, sources: [source("a")] })(NOW)
    expect(items).toHaveLength(200)
    expect(items.at(-1)?.title).toBe("Story 199")
  })
})

describe("asking whether something changed", () => {
  const headers = {
    etag: '"v1"',
    "last-modified": "Mon, 28 Dec 2026 14:00:00 GMT",
  }

  it("sends back what the source gave us and keeps the items", async () => {
    const { fetch, calls, replies } = web({ a: { body: "1@1@A", headers } })
    const poll = reader({ fetch, sources: [source("a")] })
    await poll(NOW)
    replies.a = 304
    await poll(NOW + 5 * MINUTE)
    const third = NOW + 10 * MINUTE
    const { items, statuses } = await poll(third)
    const conditional = {
      "User-Agent": "feedreader/1.0",
      "If-None-Match": '"v1"',
      "If-Modified-Since": headers["last-modified"],
    }
    expect(calls.map((call) => call.headers)).toEqual([
      { "User-Agent": "feedreader/1.0" },
      conditional,
      conditional,
    ])
    expect(items).toMatchObject([{ title: "A" }])
    expect(statuses).toMatchObject([{ okTs: third, error: null }])
  })

  it("asks for the whole answer again when it could not read the last one", async () => {
    const { fetch, calls } = web({ a: { body: "broken", headers } })
    const poll = reader({ fetch, sources: [source("a")] })
    await poll(NOW)
    await poll(NOW + HOUR)
    expect(calls[1]?.headers).toEqual({ "User-Agent": "feedreader/1.0" })
  })

  it("tells only the office that asks for it how to reach its owner", async () => {
    const { fetch, calls } = web({ a: "", www: "" })
    const office = source("bls", { url: "https://www.bls.gov/feed/cpi.rss" })
    const contact = "owner@example.com"
    await reader({ fetch, sources: [source("a"), office], contact })(NOW)
    expect(calls).toEqual([
      { id: "a", headers: { "User-Agent": "feedreader/1.0" } },
      {
        id: "www",
        headers: { "User-Agent": "feedreader/1.0 (owner@example.com)" },
      },
    ])
  })
})

describe("a source in trouble", () => {
  it("does not affect the others", async () => {
    const { fetch } = web({ a: 503, b: "1@1@B" })
    const poll = reader({ fetch, sources: [source("a"), source("b")] })
    const result = await poll(NOW)
    expect(titles(result)).toEqual(["B"])
    expect(result.statuses[0]).toMatchObject({
      okTs: null,
      error: "Answered with HTTP 503.",
    })
  })

  it("is left alone for longer after each failure, up to an hour", async () => {
    const { fetch, replies, asked } = web({ a: "1@1@A" })
    const poll = reader({ fetch, sources: [source("a")] })
    await poll(NOW)
    replies.a = 503
    asked()
    let now = NOW
    const asks = [NOW]
    while (asks.length < 7) {
      now += MINUTE
      const { items, statuses } = await poll(now)
      expect(titles({ items })).toEqual(["A"])
      expect(statuses[0]?.okTs).toBe(NOW)
      if (asked().length > 0) asks.push(now)
    }
    const waits = asks.slice(1).map((ts, n) => (ts - (asks[n] ?? 0)) / MINUTE)
    expect(waits).toEqual([5, 10, 20, 40, 60, 60])

    replies.a = "1@1@A"
    await poll(now + HOUR)
    asked()
    const { statuses } = await poll(now + HOUR + 5 * MINUTE)
    expect(asked()).toEqual(["a"])
    expect(statuses).toMatchObject([{ error: null }])
  })

  it("is left alone for as long as it asks", async () => {
    const wait = String((3 * HOUR) / SECOND)
    const { fetch, asked } = web({
      a: { status: 429, headers: { "retry-after": wait } },
    })
    const poll = reader({ fetch, sources: [source("a")] })
    await poll(NOW)
    asked()
    await poll(NOW + 3 * HOUR - 1)
    expect(asked()).toEqual([])
    await poll(NOW + 3 * HOUR)
    expect(asked()).toEqual(["a"])
  })

  it("is asked again after a day, however long it wanted", async () => {
    const { fetch, asked } = web({
      a: { status: 503, headers: { "retry-after": "999999999" } },
    })
    const poll = reader({ fetch, sources: [source("a")] })
    await poll(NOW)
    asked()
    await poll(NOW + 24 * HOUR - 1)
    expect(asked()).toEqual([])
    await poll(NOW + 24 * HOUR)
    expect(asked()).toEqual(["a"])
  })
})

describe("a state left by an older version", () => {
  it("is completed instead of trusted", async () => {
    const { fetch, asked } = web({ a: "1@1@A" })
    const old = { a: { items: [], okTs: NOW - HOUR } } as unknown as NewsState
    const poll = await pollNews(old, {
      now: NOW,
      fetch,
      sources: [source("a")],
    })
    expect(asked()).toEqual(["a"])
    expect(titles(poll)).toEqual(["A"])
  })
})

describe("what is going on right now", () => {
  const ongoing = source("a", { ongoing: true, everyMs: MINUTE })

  it("lasts for as long as it is listed", async () => {
    const { fetch, replies } = web({ a: "1@4320@Trading halted" })
    const poll = reader({ fetch, sources: [ongoing] })
    const [first] = (await poll(NOW)).items
    const [second] = (await poll(NOW + MINUTE)).items
    expect(second).toEqual(first)
    replies.a = ""
    expect(titles(await poll(NOW + 2 * MINUTE))).toEqual([])
  })

  it("is forgotten when the source has been silent for a while", async () => {
    const { fetch, replies } = web({ a: "1@1@Trading halted" })
    const poll = reader({ fetch, sources: [ongoing] })
    await poll(NOW)
    replies.a = 503
    expect(titles(await poll(NOW + 14 * MINUTE))).toEqual(["Trading halted"])
    expect(titles(await poll(NOW + 16 * MINUTE))).toEqual([])
  })

  it("is listed again when a silent source is back, although nothing changed there", async () => {
    const page = { body: "1@1@Trading halted", headers: { etag: '"v1"' } }
    const { fetch, calls, replies } = web({ a: page })
    const poll = reader({ fetch, sources: [ongoing] })
    await poll(NOW)
    replies.a = 503
    await poll(NOW + 16 * MINUTE)
    // Whoever says which version it knows would hear only that nothing changed.
    replies.a = page
    const later = await poll(NOW + 2 * HOUR)
    expect(calls.at(-1)?.headers).not.toHaveProperty("If-None-Match")
    expect(titles(later)).toEqual(["Trading halted"])
  })
})

describe("right after a scheduled event", () => {
  const event = (kind: EventKind, ts = NOW) =>
    toEvent({
      kind,
      ts,
      title: "A report",
      source: "An office",
      url: null,
      impact: 3,
      topic: "inflation",
    })
  const sources = [
    source("office", { publishes: ["cpi"], everyMs: HOUR }),
    source("other", { publishes: ["ppi"], everyMs: HOUR }),
  ]

  /** When, in seconds after the event, the office was asked. The first read is a minute early. */
  async function asks(
    until: number,
    onPoll: (now: number, replies: Record<string, unknown>) => void = () =>
      undefined
  ) {
    const { fetch, asked, replies } = web({ office: "", other: "" })
    const poll = reader({ fetch, sources, events: [event("cpi")] })
    await poll(NOW - MINUTE)
    asked()
    const times: number[] = []
    for (let now = NOW - 5 * SECOND; now <= until; now += 5 * SECOND) {
      onPoll(now, replies)
      await poll(now)
      const who = asked()
      expect(who).not.toContain("other")
      if (who.length > 0) times.push((now - NOW) / SECOND)
    }
    return times
  }

  it("asks its office every 30 seconds until the news is there", async () => {
    const times = await asks(NOW + 20 * MINUTE, (now, replies) => {
      // Published 70 seconds after the event, and dated to the event itself.
      if (now >= NOW + 70 * SECOND)
        replies.office = `1@${(now - NOW) / MINUTE}@Prices rise`
    })
    expect(times).toEqual([0, 30, 60, 90])
  })

  it("gives up after ten minutes", async () => {
    const times = await asks(NOW + 20 * MINUTE)
    expect(times).toHaveLength(20)
    expect(times.at(-1)).toBe(570)
  })

  it("still leaves an office alone that begins to refuse", async () => {
    const times = await asks(NOW + 20 * MINUTE, (now, replies) => {
      if (now >= NOW + 30 * SECOND) replies.office = 403
    })
    expect(times).toEqual([0, 30])
  })
})
