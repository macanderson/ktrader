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

/**
 * Saves a version and then names it in the list, so that the list never names one that is not
 * there. False when somebody else wrote this version first.
 */
export async function saveVersion(
  shelf: Shelf,
  {
    id,
    number,
    artifact,
    conversation,
    begins,
  }: {
    id: string
    number: number
    artifact: SavedArtifact
    conversation: string | null
    begins: string
  }
): Promise<boolean> {
  const { store, viewer } = shelf
  const isNew = await jsonDocument<Version>(
    versionName(viewer, id, number),
    parseWith(version)
  ).replace(store, { owner: tenantOf(viewer), artifact }, null)
  if (isNew === null) return false
  const { title, kind, period, madeTs } = artifact
  let isListed = true
  await changeLibrary(shelf, (all) => {
    const before = all.find((one) => one.id === id)
    // Deleted in the meantime: a new version does not bring it back.
    isListed = before !== undefined || number === 1
    if (!isListed) return all
    const rest = all.filter((one) => one.id !== id)
    const versions = (before?.versions ?? []).filter(
      (one) => one.version !== number
    )
    return [
      ...rest,
      {
        ...{ id, title, kind, period, begins, updatedTs: madeTs },
        createdTs: before?.createdTs ?? madeTs,
        versions: [...versions, { version: number, madeTs }].toSorted(
          (a, b) => a.version - b.version
        ),
        conversation: before?.conversation ?? conversation,
      },
    ]
  })
  if (!isListed) await store.remove([versionName(viewer, id, number)])
  return isListed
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
