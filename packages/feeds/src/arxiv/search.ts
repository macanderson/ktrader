/**
 * Searches arXiv, where research on markets, forecasts and statistics appears first, through
 * its public API (https://info.arxiv.org/help/api/user-manual.html). Its terms
 * (https://info.arxiv.org/help/api/tou.html) allow keeping and showing what this reads: the
 * description of a paper, not its text. They also allow one request every three seconds over
 * one connection for all our machines together, so `askArxiv` is only for the one place that
 * knows whose turn it is: `apps/web/server/capabilities/arxiv.ts`.
 */
import { XMLParser } from "fast-xml-parser"

import { type Fetch, getText, SourceError } from "../http"
import { get, list, num, text, time } from "../json"

export interface ArxivSearch {
  /** In arXiv's own words, such as `abs:"prediction market" AND cat:q-fin.TR`. */
  search: string
  order: "newest" | "best"
  most: number
  /** How many papers to pass over, for a later page. */
  skip: number
}

export interface ArxivPaper {
  /** With the version, such as "2612.36754v1". */
  id: string
  title: string
  authors: string[]
  /** When its first version came. */
  publishedTs: number
  /** When this version came. */
  changedTs: number
  /** arXiv's subjects, the main one first. */
  subjects: string[]
  summary: string
}
export type ArxivAnswer =
  | { ok: true; total: number; papers: ArxivPaper[] }
  /** arXiv could not read the search. `error` is its own sentence. */
  | { ok: false; error: string }

const SORT_BY: Record<ArxivSearch["order"], string> = {
  newest: "submittedDate",
  best: "relevance",
}

export function arxivAddress({ search, order, most, skip }: ArxivSearch) {
  const query = new URLSearchParams({
    search_query: search,
    start: String(skip),
    max_results: String(most),
    sortBy: SORT_BY[order],
    sortOrder: "descending",
  })
  return `https://export.arxiv.org/api/query?${query.toString()}`
}

/** What arXiv answered, for `readArxiv`. Throws a `SourceError` when nothing came. */
export async function askArxiv(
  address: string,
  { fetch = globalThis.fetch }: { fetch?: Fetch } = {}
): Promise<string> {
  const { body } = await getText(address, {
    // A search that arXiv cannot read comes back as 400, with the reason in a feed.
    fetch: async (url, init) => {
      const { status, body, headers } = await fetch(url, init)
      return new Response(body, {
        status: status === 400 ? 200 : status,
        headers,
      })
    },
  })
  return body
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  // "opensearch:totalResults" and "arxiv:primary_category".
  removeNSPrefix: true,
  // A title that is only a number stays text.
  parseTagValue: false,
  htmlEntities: true,
  isArray: (name) => ["entry", "author", "category"].includes(name),
})

export function readArxiv(body: string): ArxivAnswer {
  const feed = get(parseXml(body), "feed")
  const total = num(content(get(feed, "totalResults")))
  if (total === null) throw new SourceError("The answer is not from arXiv.")
  const entries = list(get(feed, "entry"))
  const refused = entries.find((entry) =>
    content(get(entry, "id")).includes("/api/errors")
  )
  if (refused) return { ok: false, error: content(get(refused, "summary")) }
  const papers = entries.flatMap(paperOf)
  // One bad entry is a slip. When all of them are bad, the form has changed.
  if (papers.length === 0 && entries.length > 0)
    throw new SourceError("The papers could not be read.")
  return { ok: true, total, papers }
}

function paperOf(entry: unknown): ArxivPaper[] {
  const [, id] =
    /\/abs\/([\w.-]+(?:\/\d+)?v\d+)$/.exec(content(get(entry, "id"))) ?? []
  const title = content(get(entry, "title"))
  const summary = content(get(entry, "summary"))
  const publishedTs = time(content(get(entry, "published")))
  const changedTs = time(content(get(entry, "updated"))) ?? publishedTs
  if (!id || title === "" || publishedTs === null || changedTs === null)
    return []
  const main = text(get(get(entry, "primary_category"), "@term"))
  const others = list(get(entry, "category")).map((one) =>
    text(get(one, "@term"))
  )
  return [
    {
      id,
      title,
      authors: list(get(entry, "author"))
        .map((author) => content(get(author, "name")))
        .filter((name) => name !== ""),
      publishedTs,
      changedTs,
      subjects: [...new Set([main, ...others])].filter((one) => one !== null),
      summary,
    },
  ]
}

function parseXml(body: string): unknown {
  try {
    return parser.parse(body)
  } catch {
    return undefined
  }
}

/** The text of an element on one line, with or without attributes. Empty when there is none. */
const content = (node: unknown): string =>
  (text(node) ?? text(get(node, "#text")) ?? "").replace(/\s+/g, " ").trim()
