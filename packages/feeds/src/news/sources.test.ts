import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

import { SourceError } from "../http"
import { pollNews } from "./poll"
import { NEWS_SOURCES } from "./sources"

const NOW = Date.UTC(2026, 11, 28, 15)

const sample = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}.xml`, import.meta.url), "utf8")

/** What a source makes of a saved answer: when, how much it matters and the headline. */
function read(id: string, body: string) {
  const source = NEWS_SOURCES.find((one) => one.id === id)
  return source
    ?.read(body, NOW)
    .map(({ ts, impact, topics, title }) => [
      new Date(ts).toISOString().slice(0, 16),
      impact,
      topics.join(),
      title,
    ])
}

describe("the official sources", () => {
  it("reads the Federal Reserve", () => {
    expect(read("fed", sample("fed"))).toEqual([
      ["2026-12-09T19:00", 3, "rates", "Federal Reserve issues FOMC statement"],
      [
        "2026-11-18T19:00",
        2,
        "rates",
        "Minutes of the Federal Open Market Committee, October 27-28, 2026",
      ],
    ])
  })

  it("dates a BLS report by its release, in winter and in summer", () => {
    expect(read("bls-cpi", sample("bls-cpi"))).toEqual([
      [
        "2026-12-10T13:30",
        3,
        "inflation",
        "CPI for all items decreases 0.1% in November; gasoline falls",
      ],
      [
        "2026-08-12T12:30",
        3,
        "inflation",
        "CPI for all items increases 0.1% in July; shelter rises",
      ],
    ])
  })

  it("reads the Bureau of Economic Analysis", () => {
    expect(read("bea", sample("bea"))).toEqual([
      [
        "2026-12-23T13:30",
        2,
        "inflation",
        "Personal Income and Outlays, November 2026",
      ],
      [
        "2026-08-26T12:30",
        2,
        "inflation",
        "Personal Income and Outlays, July 2026",
      ],
    ])
  })

  it("reads the SEC", () => {
    expect(read("sec-press", sample("sec-press"))).toEqual([
      [
        "2026-12-08T14:06",
        1,
        "regulation",
        "SEC Proposes Amendments to Broker-Dealer Financial Responsibility Requirements for Crypto Assets",
      ],
    ])
  })

  it("counts the office's own name as part of its headlines", () => {
    const body = `<rss><channel><item>
      <title>Statement on the approval of spot bitcoin funds</title>
      <link>https://example.com/statement</link>
      <pubDate>Mon, 28 Dec 2026 09:00:00 EST</pubDate>
    </item></channel></rss>`
    expect(read("sec-statements", body)).toEqual([
      [
        "2026-12-28T14:00",
        3,
        "regulation",
        "Statement on the approval of spot bitcoin funds",
      ],
    ])
  })

  it("reads the CFTC", () => {
    expect(read("cftc", sample("cftc"))).toEqual([
      [
        "2026-12-22T15:00",
        2,
        "regulation",
        "CFTC Sues California After State Seeks to Ban Event-Contract Trading on CFTC-Regulated Exchange",
      ],
    ])
  })

  it("accepts that the White House sends the full text of every document", async () => {
    const sources = NEWS_SOURCES.filter((one) => one.id === "white-house")
    const body = `${sample("white-house")}<!--${"x".repeat(1_500_000)}-->`
    const { statuses } = await pollNews(
      {},
      { now: NOW, sources, fetch: () => Promise.resolve(new Response(body)) }
    )
    expect(statuses).toMatchObject([{ okTs: NOW, error: null }])
  })

  it("reads the White House", () => {
    expect(read("white-house", sample("white-house"))).toEqual([
      [
        "2026-12-21T21:29",
        2,
        "politics",
        "ADJUSTING IMPORTS OF ANTHRACITE COAL INTO THE UNITED STATES",
      ],
    ])
  })
})

describe("the news search", () => {
  it("names the publisher and never dates news in the future", () => {
    const [search] = NEWS_SOURCES.filter(({ id }) => id === "google-bitcoin")
    expect(search?.read(sample("google-news"), NOW)).toEqual([
      {
        id: "made-up-1",
        ts: Date.UTC(2026, 11, 27, 21, 20),
        seenTs: NOW,
        source: "Example Wire",
        title: "Made-up exchange Kraken halts withdrawals for an hour",
        url: "https://news.google.com/rss/articles/made-up-1?oc=5",
        impact: 2,
        topics: ["exchange"],
      },
      {
        id: "made-up-3",
        ts: NOW,
        seenTs: NOW,
        source: "Example Daily",
        title: "Bitcoin jumps in this made-up story from the future",
        url: "https://news.google.com/rss/articles/made-up-3?oc=5",
        impact: 1,
        topics: ["market"],
      },
    ])
  })
})

describe("scheduled results", () => {
  it.each([
    ["cpi", "bls-cpi"],
    ["ppi", "bls-ppi"],
    ["jobs", "bls-empsit"],
    ["pce", "bea"],
    ["gdp", "bea"],
    ["fed-decision", "fed"],
    ["fed-minutes", "fed"],
  ] as const)("expects %s from %s alone", (kind, id) => {
    const sources = NEWS_SOURCES.filter((one) => one.publishes?.includes(kind))
    expect(sources.map((one) => one.id)).toEqual([id])
  })
})

describe("every source", () => {
  it("has its own id and a secure address", () => {
    expect(new Set(NEWS_SOURCES.map(({ id }) => id)).size).toBe(
      NEWS_SOURCES.length
    )
    for (const { url } of NEWS_SOURCES) expect(url).toMatch(/^https:/)
  })

  it.each(NEWS_SOURCES)("$id refuses a web page", ({ read: parse }) => {
    expect(() => parse("<html><p>Down for maintenance</html>", NOW)).toThrow(
      SourceError
    )
  })
})
