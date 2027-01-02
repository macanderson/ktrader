/**
 * The library of reports: makes, changes, lists, reads, renames and deletes them, for the agents
 * (`../capabilities/artifacts.ts`) and for the page (`app/api/artifacts`). Whose library it is
 * comes from the session alone.
 */
import type {
  Artifact,
  ArtifactCard,
  ArtifactKind,
  artifactInput,
  artifactRevision,
} from "@ktrader/capabilities/artifact"
import type { z } from "zod"

import type { Answer } from "../http"
import { profileOf } from "../profile"

import {
  beginningOf,
  fillBlocks,
  type SavedArtifact,
  type Sources,
} from "./fill"
import {
  deleteEntry,
  findEntry,
  type LibraryEntry,
  readLibrary,
  readVersion,
  renameEntry,
  saveVersion,
  type Shelf,
} from "./store"

const yes = <T>(value: T): Answer<T> => ({ ok: true, value })
const no = (
  status: number,
  reason: string,
  error: string
): Extract<Answer<never>, { ok: false }> => ({
  ok: false,
  status,
  refusal: { reason, error },
})
export const NOT_THERE = no(
  404,
  "no_report",
  "There is no report with this id in your library."
)

export interface Maker extends Shelf {
  now(): number
  newId(): string
  sources: Sources
  /** The conversation that asks. Null for another program. */
  conversation: string | null
}

const cardOf = (
  id: string,
  version: number,
  { title, kind, period, madeTs }: SavedArtifact
): ArtifactCard => ({ id, version, title, kind, period, madeTs })

/** Whose name stands on the title page. A report is not lost over a name. */
const accountOf = async (shelf: Shelf): Promise<string | null> =>
  (await profileOf(shelf.viewer).catch(() => null))?.name.trim() || null

export async function createArtifact(
  {
    blocks,
    period = null,
    cover = null,
    ...rest
  }: z.output<typeof artifactInput>,
  maker: Maker
): Promise<Answer<ArtifactCard>> {
  const filled = await fillBlocks(blocks, maker.sources)
  if (!filled.ok) return filled
  const artifact: SavedArtifact = {
    ...{ ...rest, period, cover, blocks: filled.value },
    ...{ account: await accountOf(maker), madeTs: maker.now() },
  }
  const id = maker.newId()
  await saveVersion(maker, {
    ...{ id, number: 1, artifact, conversation: maker.conversation },
    begins: beginningOf(artifact.blocks),
  })
  return yes(cardOf(id, 1, artifact))
}

export async function reviseArtifact(
  { id, blocks, ...asked }: z.output<typeof artifactRevision>,
  maker: Maker
): Promise<Answer<ArtifactCard>> {
  const entry = await findEntry(maker, id)
  const newest = entry?.versions.at(-1)?.version
  const before =
    entry && newest !== undefined ? await readVersion(maker, id, newest) : null
  if (!entry || newest === undefined || !before) return NOT_THERE
  const filled = blocks
    ? await fillBlocks(blocks, maker.sources, before.blocks)
    : yes(before.blocks)
  if (!filled.ok) return filled
  const artifact: SavedArtifact = {
    title: asked.title ?? entry.title,
    kind: asked.kind ?? before.kind,
    period: asked.period === undefined ? before.period : asked.period,
    cover: asked.cover === undefined ? before.cover : asked.cover,
    ...{ account: await accountOf(maker), madeTs: maker.now() },
    blocks: filled.value,
  }
  const number = newest + 1
  const isSaved = await saveVersion(maker, {
    ...{ id, number, artifact, conversation: maker.conversation },
    begins: beginningOf(artifact.blocks),
  })
  return isSaved
    ? yes(cardOf(id, number, artifact))
    : no(
        409,
        "changed",
        "Somebody else changed or deleted this report in the meantime. Read it again."
      )
}

export interface LibraryQuery {
  search?: string
  kind?: ArtifactKind
  /** Changed at this moment or later. */
  sinceTs?: number
  sort?: "newest" | "oldest" | "name"
  most: number
}

const plain = (text: string): string =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()

export async function listArtifacts(
  { search = "", kind, sinceTs = 0, sort = "newest", most }: LibraryQuery,
  shelf: Shelf
): Promise<{ reports: LibraryEntry[]; found: number; all: number }> {
  const library = await readLibrary(shelf)
  const words = plain(search).split(/\s+/).filter(Boolean)
  const found = library.filter((one) => {
    const text = plain(`${one.title} ${one.period ?? ""} ${one.begins}`)
    return (
      (kind === undefined || one.kind === kind) &&
      one.updatedTs >= sinceTs &&
      words.every((word) => text.includes(word))
    )
  })
  if (sort === "oldest") found.reverse()
  if (sort === "name")
    found.sort((a, b) => a.title.localeCompare(b.title, "en"))
  return {
    reports: found.slice(0, most),
    found: found.length,
    all: library.length,
  }
}

export interface ReadArtifact {
  entry: LibraryEntry
  version: number
  /** What the template draws, under the name that the report has now. */
  artifact: Artifact
}

/** Without a number the newest version. */
export async function readArtifact(
  { id, version }: { id: string; version?: number | undefined },
  shelf: Shelf
): Promise<Answer<ReadArtifact>> {
  const entry = await findEntry(shelf, id)
  const number = version ?? entry?.versions.at(-1)?.version
  if (
    !entry ||
    number === undefined ||
    !entry.versions.some((one) => one.version === number)
  )
    return NOT_THERE
  const artifact = await readVersion(shelf, id, number)
  return artifact
    ? yes({
        entry,
        version: number,
        artifact: { ...artifact, title: entry.title },
      })
    : NOT_THERE
}

export const renameArtifact = async (
  { id, title }: { id: string; title: string },
  shelf: Shelf
): Promise<Answer<string>> =>
  (await renameEntry(shelf, id, title))
    ? yes(`The report is called "${title}" now.`)
    : NOT_THERE

export const deleteArtifact = async (
  { id }: { id: string },
  shelf: Shelf
): Promise<Answer<string>> => {
  const entry = await findEntry(shelf, id)
  return entry && (await deleteEntry(shelf, id))
    ? yes(`Deleted the report "${entry.title}".`)
    : NOT_THERE
}
