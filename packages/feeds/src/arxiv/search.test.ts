import { readFileSync } from "node:fs"

import { describe, expect, it, vi } from "vitest"

import { type Fetch, SourceError } from "../http"
import { arxivAddress, askArxiv, readArxiv } from "./search"

/** Real answers of 30 December 2026. */
const fixture = (name: string) =>
  readFileSync(new URL(`fixtures/${name}.xml`, import.meta.url), "utf8")
const FOUND = fixture("found")
const REFUSED = fixture("refused")

const feed = (entries: string, total = "1") =>
  `<feed xmlns:opensearch="o" xmlns:arxiv="a"><opensearch:totalResults>${total}</opensearch:totalResults>${entries}</feed>`
const entry = (id: string, more = "") =>
  `<entry><id>${id}</id><title>One</title><published>2026-12-22T10:46:38Z</published>${more}</entry>`

describe("arxivAddress", () => {
  it("asks in arXiv's own words", () => {
    const address = new URL(
      arxivAddress({
        search: 'abs:"prediction market" AND (cat:q-fin.TR OR cat:q-fin.ST)',
        order: "newest",
        most: 5,
        skip: 10,
      })
    )
    expect(address.origin + address.pathname).toBe(
      "https://export.arxiv.org/api/query"
    )
    expect(Object.fromEntries(address.searchParams)).toEqual({
      search_query:
        'abs:"prediction market" AND (cat:q-fin.TR OR cat:q-fin.ST)',
      start: "10",
      max_results: "5",
      sortBy: "submittedDate",
      sortOrder: "descending",
    })
  })

  it("cannot be talked into another question", () => {
    const address = new URL(
      arxivAddress({
        search: "all:a&max_results=2000#x",
        order: "best",
        most: 1,
        skip: 0,
      })
    )
    expect(address.searchParams.getAll("max_results")).toEqual(["1"])
    expect(address.searchParams.get("sortBy")).toBe("relevance")
    expect(address.hash).toBe("")
  })
})

describe("readArxiv", () => {
  it("reads papers", () => {
    const answer = readArxiv(FOUND)
    if (!answer.ok) throw new Error(answer.error)
    expect(answer.total).toBe(40)
    expect(answer.papers).toHaveLength(3)
    const [first] = answer.papers
    expect(first).toEqual({
      id: "2612.36754v1",
      title:
        "Entropy and Randomness of Financial Time Series: Models, Tests, Applications",
      authors: ["Silvia Onofri", "Andrey Shternshis", "Stefano Marmi"],
      publishedTs: Date.UTC(2026, 11, 22, 10, 46, 38),
      changedTs: Date.UTC(2026, 11, 22, 10, 46, 38),
      subjects: ["q-fin.ST", "q-fin.CP"],
      summary: expect.stringMatching(
        /^Entropy offers .* across time scales\.$/
      ) as string,
    })
  })

  it("says that there is none", () => {
    expect(readArxiv(feed("", "0"))).toEqual({ ok: true, total: 0, papers: [] })
  })

  it("passes on why arXiv could not read a search", () => {
    expect(readArxiv(REFUSED)).toEqual({
      ok: false,
      error:
        "Invalid query string: 'ti:prediction OR all:market AND (cat:q-fin.TR'",
    })
  })

  it("puts the main subject first and names each once", () => {
    const answer = readArxiv(
      feed(
        entry(
          "http://arxiv.org/abs/q-fin/0512345v2",
          `<category term="math.PR"/><category term="q-fin.PR"/>
           <arxiv:primary_category term="q-fin.PR"/>
           <updated>2027-01-02T00:00:00Z</updated>`
        )
      )
    )
    expect(answer).toMatchObject({
      papers: [
        {
          id: "q-fin/0512345v2",
          subjects: ["q-fin.PR", "math.PR"],
          authors: [],
          changedTs: Date.UTC(2027, 0, 2),
        },
      ],
    })
  })

  it("leaves out an entry whose id is none, and fails when all are such", () => {
    const good = entry("http://arxiv.org/abs/2612.00001v1")
    const bad = entry("http://arxiv.org/abs/../../x?y=1v1")
    expect(readArxiv(feed(good + bad))).toMatchObject({
      papers: [{ id: "2612.00001v1" }],
    })
    expect(() => readArxiv(feed(bad))).toThrow(SourceError)
  })

  it.each(["", "Rate exceeded.", "<html><body>Busy</body></html>", "<feed/>"])(
    "refuses an answer that is no list of papers: %j",
    (body) => {
      expect(() => readArxiv(body)).toThrow("The answer is not from arXiv.")
    }
  )
})

describe("askArxiv", () => {
  const ask = (status: number, body: string, headers = {}) =>
    askArxiv("https://export.arxiv.org/api/query", {
      fetch: () => Promise.resolve(new Response(body, { status, headers })),
    })

  it("hands on what came, also the reason of a refusal", async () => {
    expect(await ask(200, FOUND)).toBe(FOUND)
    expect(readArxiv(await ask(400, REFUSED))).toMatchObject({ ok: false })
  })

  it("fails when arXiv is busy, with the time it asks for", async () => {
    await expect(
      ask(503, "Busy", { "retry-after": "120" })
    ).rejects.toMatchObject({
      message: "Answered with HTTP 503.",
      retryAfterMs: 120_000,
    })
  })

  it("sends nothing about who runs this", async () => {
    const fetch = vi.fn<Fetch>(() => Promise.resolve(new Response(FOUND)))
    await askArxiv("https://export.arxiv.org/api/query", { fetch })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0]?.[1]?.headers).toEqual({})
  })
})
