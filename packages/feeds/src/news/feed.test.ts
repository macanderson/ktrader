import { describe, expect, it } from "vitest"

import { SourceError } from "../http"
import { parseFeed } from "./feed"

const rss = (items: string) =>
  `<rss version="2.0"><channel><title>News</title>${items}</channel></rss>`

describe("parseFeed", () => {
  it("reads RSS", () => {
    const [entry] = parseFeed(
      rss(`<item>
        <title>
          <![CDATA[Two   lines
          & a sign]]>
        </title>
        <link>https://example.com/a?b=1&amp;c=2</link>
        <guid isPermaLink="false">a-1</guid>
        <pubDate>Wed, 23 Dec 2026 08:30:00 EST</pubDate>
        <source url="https://wire.example.com">Example Wire</source>
      </item>`)
    )
    expect(entry).toEqual({
      id: "a-1",
      ts: Date.UTC(2026, 11, 23, 13, 30),
      title: "Two lines & a sign",
      url: "https://example.com/a?b=1&c=2",
      publisher: "Example Wire",
    })
  })

  it("reads Atom", () => {
    const [entry] = parseFeed(`<feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title>A title &#8217;quoted&#8217;</title>
        <link href="https://example.com/b"/>
        <id>b-1</id>
        <published>2026-12-10T08:00:44.161-05:00</published>
      </entry></feed>`)
    expect(entry).toEqual({
      id: "b-1",
      ts: Date.UTC(2026, 11, 10, 13, 0, 44, 161),
      title: "A title ’quoted’",
      url: "https://example.com/b",
      publisher: null,
    })
  })

  it("keeps an entry without an id or a readable date", () => {
    const [entry] = parseFeed(
      rss(
        `<item><title>1984</title><link>https://example.com/c</link><pubDate>soon</pubDate></item>`
      )
    )
    expect(entry).toMatchObject({
      id: "https://example.com/c",
      ts: null,
      title: "1984",
    })
  })

  const unusable = `<item><title>No link</title></item>
    <item><title>Script</title><link>javascript:alert(1)</link></item>
    <item><title> </title><link>https://example.com/d</link></item>`

  it("drops entries nobody could open or read", () => {
    const usable = `<item><title>Fine</title><link>https://example.com/e</link></item>`
    const entries = parseFeed(rss(unusable + usable))
    expect(entries.map(({ title }) => title)).toEqual(["Fine"])
  })

  it("does not take a feed of unreadable entries for a quiet day", () => {
    expect(() => parseFeed(rss(unusable))).toThrow(SourceError)
  })

  it("takes a feed with nothing in it", () => {
    expect(parseFeed(rss(""))).toEqual([])
  })

  it.each([
    ["nothing", ""],
    ["a web page", "<!doctype html><html><body><p>Busy</body></html>"],
    ["JSON", `{"error":"busy"}`],
    ["half a feed", rss("<item><title>Half").slice(0, 50)],
    [
      "a trap",
      `<!DOCTYPE rss [<!ENTITY a SYSTEM "file:///etc/hostname">]><rss><channel><item><title>&a;</title><link>https://example.com/e</link></item></channel></rss>`,
    ],
  ])("refuses %s", (_, body) => {
    expect(() => parseFeed(body)).toThrow(SourceError)
  })
})
