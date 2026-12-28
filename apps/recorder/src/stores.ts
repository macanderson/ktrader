/**
 * Where finished files are kept: one interface and two working kinds. A folder,
 * which is a mounted disk, and the project's private Blob store. The recorder
 * writes every file to two of them.
 *
 * The Blob store is `@ktrader/db/blob`, as the rest of ktrader uses it. Its
 * folder kind is not used here: it reads every file to list a folder and keeps
 * a whole file in memory, which is fine for documents and wrong for weeks of
 * recordings.
 */
import { createHash, randomUUID } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises"
import { dirname, join, sep } from "node:path"
import { pipeline } from "node:stream/promises"

import { blobStore, memoryStore } from "@ktrader/db/blob"
import type { DocumentStore } from "@ktrader/db/blob"

export interface FileStore {
  readonly kind: "folder" | "blob" | "memory"
  /** Says where it is, without any secret. */
  readonly label: string
  /** Copies a file from this machine. Replaces what was there. */
  putFile(name: string, path: string): Promise<void>
  put(name: string, body: Uint8Array): Promise<void>
  /** Null when there is no such file. */
  read(name: string): Promise<Uint8Array | null>
  /** The SHA-256 of what is really stored, read back from the store. Null when there is no such file. */
  checksum(name: string): Promise<string | null>
  /** Every name that starts with `prefix`, in order. */
  list(prefix: string): Promise<string[]>
  /** Names that do not exist are ignored. */
  remove(names: readonly string[]): Promise<void>
}

export const sha256 = (body: Uint8Array): string =>
  createHash("sha256").update(body).digest("hex")

/** The SHA-256 of a file on this machine, without holding it in memory. */
export async function fileChecksum(path: string): Promise<string> {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>)
    hash.update(chunk)
  return hash.digest("hex")
}

/** Plain segments only: a name can never climb out of its folder. */
function checked(name: string): string {
  if (!/^[A-Za-z0-9_][\w.-]*(\/[A-Za-z0-9_][\w.-]*)*$/.test(name))
    throw new Error(`not a file name: ${JSON.stringify(name)}`)
  return name
}

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT"

/** Makes sure a file's bytes are on the disk before it gets its final name. */
async function syncFile(path: string): Promise<void> {
  const handle = await open(path, "r")
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** A folder on a mounted disk. Files appear under their final name only when they are complete. */
export function folderFiles(root: string): FileStore {
  const pathOf = (name: string): string => join(root, checked(name))

  /** Written next to the target and moved into place, so nobody ever reads half a file. */
  const place = async (
    name: string,
    write: (temporary: string) => Promise<void>
  ): Promise<void> => {
    const path = pathOf(name)
    const temporary = `${path}.${randomUUID()}.tmp`
    await mkdir(dirname(path), { recursive: true })
    try {
      await write(temporary)
      await syncFile(temporary)
      await rename(temporary, path)
    } catch (error) {
      await rm(temporary, { force: true })
      throw error
    }
  }

  return {
    kind: "folder",
    label: `folder ${root}`,
    putFile: (name, path) =>
      place(name, (temporary) =>
        pipeline(createReadStream(path), createWriteStream(temporary))
      ),
    put: (name, body) => place(name, (temporary) => writeFile(temporary, body)),
    async read(name) {
      try {
        return new Uint8Array(await readFile(pathOf(name)))
      } catch (error) {
        if (isMissing(error)) return null
        throw error
      }
    },
    async checksum(name) {
      try {
        return await fileChecksum(pathOf(name))
      } catch (error) {
        if (isMissing(error)) return null
        throw error
      }
    },
    async list(prefix) {
      let entries
      try {
        entries = await readdir(root, { recursive: true, withFileTypes: true })
      } catch (error) {
        if (isMissing(error)) return []
        throw error
      }
      return entries
        .filter((entry) => entry.isFile() && !entry.name.endsWith(".tmp"))
        .map((entry) =>
          join(entry.parentPath, entry.name)
            .slice(root.length + 1)
            .replaceAll(sep, "/")
        )
        .filter((name) => name.startsWith(prefix))
        .sort()
    },
    async remove(names) {
      for (const name of names) await rm(pathOf(name), { force: true })
    },
  }
}

/** The project's document store, private Blob or memory, seen as a place for files. */
export function documentFiles(store: DocumentStore): FileStore {
  if (store.kind === "folder")
    throw new Error(
      "Use folderFiles for a folder. It does not load whole files."
    )
  const read = async (name: string): Promise<Uint8Array | null> =>
    (await store.read(checked(name)))?.body ?? null
  return {
    kind: store.kind,
    label: store.kind === "blob" ? "private Blob store" : "memory",
    async putFile(name, path) {
      await store.write(checked(name), await readFile(path))
    },
    async put(name, body) {
      await store.write(checked(name), body)
    },
    read,
    async checksum(name) {
      const body = await read(name)
      return body && sha256(body)
    },
    async list(prefix) {
      const names: string[] = []
      for (let next: string | null | undefined; next !== null;) {
        const page = await store.list(prefix, next)
        names.push(...page.documents.map(({ name }) => name))
        next = page.next
      }
      return names.sort()
    },
    remove: (names) => store.remove(names.map(checked)),
  }
}

/** The setting was not understood. The message says what to write instead. */
export class StoreSettingError extends Error {
  override readonly name = "StoreSettingError"
}

/**
 * Reads `RECORDER_PRIMARY` or `RECORDER_SECOND_COPY`: "folder:/mnt/recordings"
 * or "blob". "memory" keeps nothing and is for trying things out. Null for
 * "none", which only the second copy may be.
 */
export function openStore(
  setting: string | undefined,
  variable: string,
  env: Record<string, string | undefined>
): FileStore | null {
  const value = setting?.trim() ?? ""
  const how = `Set ${variable} to "folder:/a/mounted/disk" or to "blob".`
  if (value === "")
    throw new StoreSettingError(`${variable} is not set. ${how}`)
  if (value === "none") return null
  if (value === "memory") return documentFiles(memoryStore())
  if (value === "blob") {
    if (!env.BLOB_READ_WRITE_TOKEN && !env.BLOB_STORE_ID)
      throw new StoreSettingError(
        `${variable} is "blob", but BLOB_READ_WRITE_TOKEN is not set. Copy the token of the private Blob store from the Vercel project.`
      )
    return documentFiles(blobStore())
  }
  const folder = /^folder:(.+)$/.exec(value)?.[1]
  if (folder === undefined || !folder.startsWith("/"))
    throw new StoreSettingError(
      `${variable} is ${JSON.stringify(value)}, which is not a place to keep files. ${how} The folder must be a full path.`
    )
  return folderFiles(folder)
}
