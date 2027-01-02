/**
 * Where the reports of the library are kept: `artifacts/<tenant>/index.json` with a line for each,
 * and `artifacts/<tenant>/<id>/<version>.json` with one version, which is never written again.
 *
 * ONE TENANT. Everything here takes the viewer of the session, the store it gets holds the
 * documents of that tenant alone (`storageOf`), and each document says whose it is and is
 * checked for it. An id from somebody else's library is an id that is not there.
 */
import { artifactId } from "@ktrader/capabilities/artifact"
import { ARTIFACT_KINDS } from "@ktrader/capabilities/artifact-kind"
import {
  type DocumentStore,
  tenantFolder,
  tenantOf,
  type Viewer,
} from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db/documents"
import { z } from "zod"

import { ownDocument } from "../agent/own-document"

import type { SavedArtifact } from "./fill"

const moment = z.int().min(0)
const entry = z.object({
  id: artifactId,
  title: z.string().min(1),
  kind: z.enum(ARTIFACT_KINDS).catch("other"),
  period: z.string().nullable(),
  /** The first words of it, for the list and the search. */
  begins: z.string(),
  createdTs: moment,
  updatedTs: moment,
  /** The oldest first. */
  versions: z
    .array(z.object({ version: z.int().min(1), madeTs: moment }))
    .min(1),
  /** The conversation that it came from. Null for one of another program. */
  conversation: z.string().nullable(),
})
export type LibraryEntry = z.output<typeof entry>

const index = z.object({ owner: z.string(), artifacts: z.array(entry) })
type Index = z.output<typeof index>

/** The blocks are as this file wrote them. The template shows nothing for one that it does not know. */
const version = z.object({
  owner: z.string(),
  artifact: z.custom<SavedArtifact>(
    (saved) =>
      typeof saved === "object" &&
      saved !== null &&
      typeof (saved as Partial<SavedArtifact>).title === "string" &&
      Array.isArray((saved as Partial<SavedArtifact>).blocks)
  ),
})
type Version = z.output<typeof version>

const parseWith =
  <T>(schema: z.ZodType<T>) =>
  (saved: unknown): T | null => {
    const read = schema.safeParse(saved)
    return read.success ? read.data : null
  }

export interface Shelf {
  store: DocumentStore
  viewer: Viewer
}

const indexOf = (viewer: Viewer) =>
  ownDocument<Index>(
    tenantOf(viewer),
    `${tenantFolder("artifacts", viewer)}index.json`,
    parseWith(index)
  )
const versionName = (viewer: Viewer, id: string, number: number): string =>
  `${tenantFolder("artifacts", viewer)}${artifactId.parse(id)}/${number}.json`

/** The one that changed last comes first. */
export async function readLibrary({
  store,
  viewer,
}: Shelf): Promise<LibraryEntry[]> {
  const { value } = await indexOf(viewer).load(store)
  return (value?.artifacts ?? []).toSorted((a, b) => b.updatedTs - a.updatedTs)
}

export const findEntry = async (
  shelf: Shelf,
  id: string
): Promise<LibraryEntry | null> =>
  (await readLibrary(shelf)).find((one) => one.id === id) ?? null

const changeLibrary = (
  { store, viewer }: Shelf,
  change: (all: LibraryEntry[]) => LibraryEntry[]
): Promise<void> =>
  updateDocument(store, indexOf(viewer), (saved, isDamaged) => {
    // Writing over it would drop every report from the list.
    if (isDamaged) throw new Error("The list of the library is damaged.")
    return {
      owner: tenantOf(viewer),
      artifacts: change(saved?.artifacts ?? []),
    }
  })

export async function readVersion(
  { store, viewer }: Shelf,
  id: string,
  number: number
): Promise<SavedArtifact | null> {
  const { value } = await ownDocument<Version>(
    tenantOf(viewer),
    versionName(viewer, id, number),
    parseWith(version)
  ).load(store)
  return value?.artifact ?? null
}

/** A version that nobody finished leaves its number used. More of them in a row mean something else. */
const MOST_TRIES = 20

/**
 * Saves a version and then names it in the list, so that the list never names one that is not
 * there. Null when somebody else changed or deleted the report since `after`, and nothing is
 * saved then. Otherwise its number: one that a save wrote and never came to name is passed
 * over, because a version is never written again.
 */
export async function saveVersion(
  shelf: Shelf,
  {
    id,
    after,
    artifact,
    keepsTitle = false,
    conversation,
    begins,
  }: {
    id: string
    /** The newest version that it was made from. Null for a new report. */
    after: number | null
    artifact: SavedArtifact
    /** The name in the list stays, also one that it got while this version was made. */
    keepsTitle?: boolean
    conversation: string | null
    begins: string
  }
): Promise<number | null> {
  const { store, viewer } = shelf
  const isNewest = (one: LibraryEntry | null | undefined): boolean =>
    (one?.versions.at(-1)?.version ?? null) === after
  const write = (number: number): Promise<string | null> =>
    jsonDocument<Version>(
      versionName(viewer, id, number),
      parseWith(version)
    ).replace(store, { owner: tenantOf(viewer), artifact }, null)
  const first = (after ?? 0) + 1
  let number = first
  while ((await write(number)) === null) {
    if (!isNewest(await findEntry(shelf, id))) return null
    if (number === first + MOST_TRIES)
      throw new Error("No number is free for a new version of a report.")
    number += 1
  }
  const { title, kind, period, madeTs } = artifact
  let isListed = true
  await changeLibrary(shelf, (all) => {
    const before = all.find((one) => one.id === id)
    // Deleted or changed in the meantime: this version does not bring it back or hide the other.
    isListed = isNewest(before)
    if (!isListed) return all
    return [
      ...all.filter((one) => one.id !== id),
      {
        ...{ id, kind, period, begins, updatedTs: madeTs },
        title: keepsTitle ? (before?.title ?? title) : title,
        createdTs: before?.createdTs ?? madeTs,
        versions: [...(before?.versions ?? []), { version: number, madeTs }],
        conversation: before?.conversation ?? conversation,
      },
    ]
  })
  if (isListed) return number
  await store.remove([versionName(viewer, id, number)])
  return null
}

/** False when there is none with this id. */
export async function renameEntry(
  shelf: Shelf,
  id: string,
  title: string
): Promise<boolean> {
  let isThere = false
  await changeLibrary(shelf, (all) => {
    isThere = all.some((one) => one.id === id)
    return all.map((one) => (one.id === id ? { ...one, title } : one))
  })
  return isThere
}

/** Takes it out of the list and then deletes every version. False when there is none with this id. */
export async function deleteEntry(shelf: Shelf, id: string): Promise<boolean> {
  if ((await findEntry(shelf, id)) === null) return false
  const { store, viewer } = shelf
  await changeLibrary(shelf, (all) => all.filter((one) => one.id !== id))
  const folder = `${tenantFolder("artifacts", viewer)}${artifactId.parse(id)}/`
  for (;;) {
    const { documents } = await store.list(folder)
    if (documents.length === 0) return true
    await store.remove(documents.map(({ name }) => name))
  }
}
