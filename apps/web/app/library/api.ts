/** What the library's pages and `/api/artifacts` say to each other. Safe in the browser. */
import type { ArtifactKind } from "@ktrader/capabilities/artifact-kind"

export const LIBRARY_URL = "/api/artifacts"

export const SORTS = ["newest", "oldest", "name"] as const
export type Sort = (typeof SORTS)[number]

/** What the list is narrowed to. Null leaves it open. */
export interface LibraryAsk {
  search: string
  kind: ArtifactKind | null
  /** Changed within so many days. */
  days: number | null
  sort: Sort
  /** So many at most. */
  most: number
}
/** As many cards as a page brings at once. */
export const AT_ONCE = 24

export interface ReportRow {
  id: string
  title: string
  kind: ArtifactKind
  period: string | null
  /** Its first words. */
  begins: string
  createdTs: number
  updatedTs: number
  /** The oldest first. */
  versions: { version: number; madeTs: number }[]
  /** The conversation that it came from. */
  conversation: string | null
}
export interface LibraryShown {
  reports: ReportRow[]
  /** How many fit what was asked for. */
  found: number
  /** How many there are. */
  all: number
}

/** One report, ready for a frame with `SANDBOX`. */
export interface ReportShown {
  report: ReportRow
  version: number
  html: string
}

export type Ink = "light" | "dark"
export type Paper = "letter" | "a4"
export type Turn = "auto" | "portrait" | "landscape"
export interface PaperAsk {
  version: number
  paper: Paper
  turn: Turn
  /** With a cover page and a table of contents. Null leaves it to the report and its length. */
  cover: boolean | null
}
/** The pages before they are printed. */
export interface PaperShown {
  /** For a frame with `SANDBOX`. */
  html: string
  pages: number
  /** Without the cover and the contents. */
  ownPages: number
  hasCover: boolean
  isLandscape: boolean
}

export type LibraryChange =
  { do: "rename"; id: string; title: string } | { do: "delete"; id: string }

export function libraryQuery(ask: LibraryAsk): string {
  const query = new URLSearchParams({ sort: ask.sort, most: String(ask.most) })
  if (ask.search.trim() !== "") query.set("search", ask.search.trim())
  if (ask.kind !== null) query.set("kind", ask.kind)
  if (ask.days !== null) query.set("days", String(ask.days))
  return `?${query}`
}

const reportUrl = (id: string): string =>
  `${LIBRARY_URL}/${encodeURIComponent(id)}`

export const reportShownUrl = (
  id: string,
  version: number | null,
  ink: Ink
): string =>
  `${reportUrl(id)}?${new URLSearchParams({ ink, ...(version !== null && { version: String(version) }) })}`

const paperQuery = ({ version, paper, turn, cover }: PaperAsk) =>
  new URLSearchParams({
    ...{ version: String(version), paper, turn },
    ...(cover !== null && { cover: cover ? "1" : "0" }),
  })
export const paperUrl = (id: string, ask: PaperAsk): string =>
  `${reportUrl(id)}/paper?${paperQuery(ask)}`

/** The file. `save`: the browser keeps it, where it would show it otherwise. */
export function pdfUrl(id: string, ask: PaperAsk, save: boolean): string {
  const query = paperQuery(ask)
  if (save) query.set("save", "1")
  return `${reportUrl(id)}/pdf?${query}`
}

/** The first page, small. */
export const pictureUrl = (id: string, version: number): string =>
  `${reportUrl(id)}/picture?version=${version}`
