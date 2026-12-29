import { describe, expect, it } from "vitest"

import { getText, SourceError, userAgentFor } from "./http"

const answer = (body: string | null, init?: ResponseInit) => () =>
  Promise.resolve(new Response(body, init))

const failure = (fetch: () => Promise<Response>) =>
  getText("https://example.test", { fetch }).then(
    () => null,
    (error: unknown) => error
  )

describe("getText", () => {
  it("returns the body, including characters split over two chunks", async () => {
    const bytes = new TextEncoder().encode("5 €")
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(bytes.slice(0, 3))
        stream.enqueue(bytes.slice(3))
        stream.close()
      },
    })
    const { body: text, changed } = await getText("https://example.test", {
      fetch: () => Promise.resolve(new Response(body)),
    })
    expect(text).toBe("5 €")
    expect(changed).toBe(true)
  })

  it("treats 304 as good news", async () => {
    const { changed } = await getText("https://example.test", {
      fetch: answer(null, { status: 304 }),
    })
    expect(changed).toBe(false)
  })

  it("stops reading an answer that is too large", async () => {
    await expect(
      getText("https://example.test", {
        fetch: answer("x".repeat(101)),
        maxBytes: 100,
      })
    ).rejects.toThrow("larger than expected")
  })

  it("reads how long to stay away, in seconds or as a date", async () => {
    const status = 429
    expect(
      await failure(answer("", { status, headers: { "Retry-After": "120" } }))
    ).toMatchObject({
      message: "Answered with HTTP 429.",
      retryAfterMs: 120_000,
    })
    const date = new Date(Date.now() + 60_000).toUTCString()
    const dated = await failure(
      answer("", { status, headers: { "Retry-After": date } })
    )
    expect(dated).toBeInstanceOf(SourceError)
    const { retryAfterMs } = dated as SourceError
    expect(retryAfterMs).toBeGreaterThan(50_000)
    expect(retryAfterMs).toBeLessThanOrEqual(60_000)
    expect(
      await failure(answer("", { status, headers: { "Retry-After": "soon" } }))
    ).toMatchObject({ retryAfterMs: 0 })
  })

  it("tells a timeout from a broken connection", async () => {
    const timeout = new DOMException("", "TimeoutError")
    expect(await failure(() => Promise.reject(timeout))).toMatchObject({
      message: "No answer within 8 seconds.",
    })
    expect(
      await failure(() => Promise.reject(new TypeError("fetch failed")))
    ).toMatchObject({ message: "The connection failed." })
  })
})

describe("userAgentFor", () => {
  const bls = "https://www.bls.gov/feed/cpi.rss"

  it("names the owner's address to BLS and to nobody else", () => {
    const contact = " owner@example.com "
    expect(userAgentFor(bls, contact)).toBe(
      "feedreader/1.0 (owner@example.com)"
    )
    for (const url of [
      "https://www.sec.gov/news/pressreleases.rss",
      "https://www.bls.gov.example.com/feed/cpi.rss",
    ])
      expect(userAgentFor(url, contact)).toBe("feedreader/1.0")
  })

  it("leaves out what is not an address", () => {
    for (const contact of [undefined, "", "owner", "a@example.com\nX-More: 1"])
      expect(userAgentFor(bls, contact)).toBe("feedreader/1.0")
  })
})
