/** Reads the two formats news feeds come in, RSS and Atom. */
import { XMLParser } from "fast-xml-parser"

import { SourceError } from "../http"
import { get, list, text, time, webAddress } from "../json"

export interface FeedEntry {
  /** Stays the same for as long as the feed lists the entry. */
  id: string
  /** Null when the feed gives no date we can read. */
  ts: number | null
  title: string
  url: string
  /** Named by feeds that collect headlines from many publishers. */
  publisher: string | null
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  // A title that is only a number stays text.
  parseTagValue: false,
  // Needed for &#8217; and the like.
  htmlEntities: true,
  // Article texts are long and never used.
  stopNodes: ["*.description", "*.content", "*.content:encoded"],
  isArray: (name) => name === "item" || name === "entry",
})

export function parseFeed(body: string): FeedEntry[] {
  const document = parseXml(body)
  const rss = get(document, "rss")
  const atom = get(document, "feed")
  if (rss === undefined && atom === undefined)
    throw new SourceError("The answer is not a news feed.")

  const nodes = [
    ...list(get(get(rss, "channel"), "item")),
    ...list(get(atom, "entry")),
  ]
  const entries = nodes.flatMap((node) => {
    const link = get(node, "link")
    const url = webAddress(content(link) || get(link, "@href"))
    const title = content(get(node, "title")).replace(/\s+/g, " ")
    if (title === "" || url === null) return []
    return [
      {
        id: content(get(node, "guid")) || content(get(node, "id")) || url,
        ts: time(
          content(get(node, "pubDate")) || content(get(node, "published"))
        ),
        title,
        url,
        publisher: content(get(node, "source")) || null,
      },
    ]
  })
  // One bad entry is a slip. When all of them are bad, the feed has changed and we would miss everything.
  if (entries.length === 0 && nodes.length > 0)
    throw new SourceError("The entries of the feed could not be read.")
  return entries
}

function parseXml(body: string): unknown {
  try {
    return parser.parse(body)
  } catch {
    return undefined
  }
}

/** The text of an element, with or without attributes. Empty when there is none. */
function content(node: unknown): string {
  return (text(node) ?? text(get(node, "#text")) ?? "").trim()
}
