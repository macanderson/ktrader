/**
 * What the addresses under `/api/artifacts` answer. The routes only add who is asking, and the
 * browser tests answer with the same code (`e2e/library-samples.ts`).
 */
import { artifactId, artifactInput } from "@ktrader/capabilities/artifact"
import { ARTIFACT_KINDS } from "@ktrader/capabilities/artifact-kind"
import { toSvg } from "@ktrader/charts/scene"
import { paperOf } from "@ktrader/reports/paper/document"
import { pdfOf } from "@ktrader/reports/paper/pdf"
import { previewHtml } from "@ktrader/reports/paper/preview"
import { screenHtml } from "@ktrader/reports/screen"
import { z } from "zod"

import {
  AT_ONCE,
  type LibraryChange,
  type LibraryShown,
  type PaperShown,
  type ReportShown,
  SORTS,
} from "../../app/library/api"
import type { Answer } from "../http"

import {
  deleteArtifact,
  listArtifacts,
  NOT_THERE,
  type ReadArtifact,
  readArtifact,
  renameArtifact,
} from "./library"
import type { Shelf } from "./store"

const DAY = 86_400_000

/** What an address asks for. A part that makes no sense counts as left out. */
const listAsked = z.object({
  search: z.string().max(200).catch(""),
  kind: z.enum(ARTIFACT_KINDS).optional().catch(undefined),
  days: z.coerce.number().int().min(1).max(36_500).optional().catch(undefined),
  sort: z.enum(SORTS).catch("newest"),
  most: z.coerce.number().int().min(1).max(1_000).catch(AT_ONCE),
})
const versionAsked = z.coerce.number().int().min(1).optional().catch(undefined)
const paperAsked = z.object({
  version: versionAsked,
  paper: z.enum(["letter", "a4"]).catch("letter"),
  turn: z.enum(["auto", "portrait", "landscape"]).catch("auto"),
  cover: z
    .enum(["0", "1"])
    .transform((said) => said === "1")
    .nullable()
    .catch(null),
})
const change = z.discriminatedUnion("do", [
  z.strictObject({
    do: z.literal("rename"),
    id: artifactId,
    title: artifactInput.shape.title,
  }),
  z.strictObject({ do: z.literal("delete"), id: artifactId }),
])
export const isLibraryChange = (sent: unknown): sent is LibraryChange =>
  change.safeParse(sent).success

export async function libraryShown(
  query: URLSearchParams,
  shelf: Shelf,
  now: number
): Promise<Answer<LibraryShown>> {
  const { days, kind, ...asked } = listAsked.parse(Object.fromEntries(query))
  return {
    ok: true,
    value: await listArtifacts(
      {
        ...asked,
        ...(kind !== undefined && { kind }),
        ...(days !== undefined && { sinceTs: now - days * DAY }),
      },
      shelf
    ),
  }
}

/** A report by what its address says. An id of another form is one that is not there. */
const found = (
  id: string,
  query: URLSearchParams,
  shelf: Shelf
): Promise<Answer<ReadArtifact>> =>
  artifactId.safeParse(id).success
    ? readArtifact(
        { id, version: versionAsked.parse(query.get("version") ?? undefined) },
        shelf
      )
    : Promise.resolve(NOT_THERE)

export async function reportShown(
  id: string,
  query: URLSearchParams,
  shelf: Shelf
): Promise<Answer<ReportShown>> {
  const read = await found(id, query, shelf)
  if (!read.ok) return read
  const { entry, version, artifact } = read.value
  const ink = query.get("ink") === "dark" ? "dark" : "light"
  return {
    ok: true,
    value: { report: entry, version, html: screenHtml(artifact, ink) },
  }
}

const choiceOf = (query: URLSearchParams) =>
  paperAsked.parse(Object.fromEntries(query))

export async function paperShown(
  id: string,
  query: URLSearchParams,
  shelf: Shelf
): Promise<Answer<PaperShown>> {
  const read = await found(id, query, shelf)
  if (!read.ok) return read
  const paper = paperOf(read.value.artifact, choiceOf(query))
  const { pages, ownPages, hasCover, isLandscape } = paper
  return {
    ok: true,
    value: {
      ...{ html: previewHtml(paper), pages: pages.length },
      ...{ ownPages, hasCover, isLandscape },
    },
  }
}

/** "Bot results, December 2026" as the name of a file. */
const fileName = (title: string): string =>
  title
    .normalize("NFKD")
    .replace(/[^\w]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 80) || "report"

export async function reportPdf(
  id: string,
  query: URLSearchParams,
  shelf: Shelf
): Promise<Response | Answer<never>> {
  const read = await found(id, query, shelf)
  if (!read.ok) return read
  const { artifact } = read.value
  const bytes = await pdfOf(paperOf(artifact, choiceOf(query)))
  const how = query.get("save") === "1" ? "attachment" : "inline"
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${how}; filename="ktrader-${fileName(artifact.title)}.pdf"`,
      "Cache-Control": "no-store",
    },
  })
}

/** The first page of the report itself, small, as a picture for its card. */
export async function reportPicture(
  id: string,
  query: URLSearchParams,
  shelf: Shelf
): Promise<Response | Answer<never>> {
  const read = await found(id, query, shelf)
  if (!read.ok) return read
  const { width, height, pages } = paperOf(read.value.artifact, {
    cover: false,
  })
  // Nothing is filled on paper, so the picture has to bring the white of the page with it.
  const svg = toSvg({ width, height, marks: pages[0]?.marks ?? [] }).replace(
    /<svg ([^>]*)>/,
    `<svg font-family="system-ui, sans-serif" $1><rect width="100%" height="100%" fill="#fff"/>`
  )
  return new Response(svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      // Opened by itself it is a document of this site. It may do nothing then.
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "Cache-Control": "private, no-store",
    },
  })
}

export const changeLibrary = (
  asked: LibraryChange,
  shelf: Shelf
): Promise<Answer<string>> =>
  asked.do === "rename"
    ? renameArtifact(asked, shelf)
    : deleteArtifact(asked, shelf)
