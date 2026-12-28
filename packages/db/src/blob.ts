/**
 * Named documents: what was learned, the last hours of the journal, what the
 * owner wants from the bot, the backtest data. One interface and three places to
 * keep them: a private Vercel Blob store, a folder for local development, and
 * memory when neither is set up. Server only.
 */
import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises"
import { dirname, join, sep } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import {
  BlobNotFoundError,
  BlobPreconditionFailedError,
  del,
  get,
  list,
  put,
} from "@vercel/blob"

import { chunks } from "./rows"

export interface StoredDocument {
  body: Uint8Array
  /** Names this exact version. */
  etag: string
}

export interface DocumentStore {
  /** `memory` means nothing outlives the process, and the page has to say so. */
  readonly kind: "blob" | "folder" | "memory"
  /** The newest version, never a cached one. Null when there is none. */
  read(name: string): Promise<StoredDocument | null>
  /** Creates or replaces, and returns the new ETag. */
  write(name: string, body: string | Uint8Array): Promise<string>
  /**
   * Writes only while the stored version is still `expected` (null: while there is
   * none) and returns the new ETag, or null when somebody else was first.
   *
   * After a dropped connection that "somebody else" can be this very write, so
   * read again and make the change again: changes have to be safe to repeat.
   */
  compareAndSwap(
    name: string,
    body: string | Uint8Array,
    expected: string | null
  ): Promise<string | null>
  /** In name order, a page at a time. Ask again with `next` until it is null. */
  list(
    prefix: string,
    next?: string | null
  ): Promise<{
    documents: { name: string; etag: string }[]
    next: string | null
  }>
  /** Names that do not exist are ignored. */
  remove(names: string[]): Promise<void>
}

/**
 * The store this deployment is set up for, the same one for the whole process.
 * It hangs on `globalThis` because the dev server reloads modules, and documents
 * kept in memory have to survive that.
 */
export function getDocuments(): DocumentStore {
  const shared = globalThis as { ktraderDocuments?: DocumentStore }
  return (shared.ktraderDocuments ??= openDocuments(process.env))
}

export function openDocuments(
  env: Record<string, string | undefined>
): DocumentStore {
  // Vercel sets the store id; the token is for a bot that runs somewhere else.
  if (env.BLOB_STORE_ID || env.BLOB_READ_WRITE_TOKEN) return blobStore()
  const folder =
    env.VERCEL || env.NODE_ENV === "production" || env.NODE_ENV === "test"
      ? null
      : workspaceFolder(process.cwd())
  return folder ? folderStore(join(folder, "data", "documents")) : memoryStore()
}

/** The repository, so that the web app and the bot find the same folder. */
function workspaceFolder(from: string): string | null {
  if (existsSync(join(from, "pnpm-workspace.yaml"))) return from
  const parent = dirname(from)
  return parent === from ? null : workspaceFolder(parent)
}

/** Always a copy. (`slice` would not be one: a Node `Buffer` gives a view of the same memory.) */
const toBytes = (body: string | Uint8Array): Uint8Array =>
  typeof body === "string"
    ? new TextEncoder().encode(body)
    : new Uint8Array(body)

/** Plain segments only: a name can never climb out of its folder. */
function checked(name: string): string {
  if (!/^[A-Za-z0-9_][\w.-]*(\/[A-Za-z0-9_][\w.-]*)*$/.test(name))
    throw new Error(`not a document name: ${JSON.stringify(name)}`)
  return name
}

const TIMEOUT_MS = 10_000

/**
 * A private Blob store. Without a token it is the deployment's own. With one
 * it is the store that token belongs to, such as a second store for a second
 * copy.
 */
export function blobStore(token?: string): DocumentStore {
  /** Goes into every call. Empty for the deployment's own store. */
  const own = token === undefined ? {} : { token }
  const save = async (
    name: string,
    body: string | Uint8Array,
    condition: { allowOverwrite: boolean; ifMatch?: string }
  ): Promise<string> => {
    const { etag } = await put(checked(name), Buffer.from(toBytes(body)), {
      access: "private",
      addRandomSuffix: false,
      // The library would otherwise go on trying for a quarter of an hour.
      abortSignal: AbortSignal.timeout(TIMEOUT_MS),
      ...condition,
      ...own,
    })
    return strong(etag)
  }

  const readOnce = async (name: string): Promise<StoredDocument | null> => {
    const found = await get(name, {
      access: "private",
      useCache: false,
      abortSignal: AbortSignal.timeout(TIMEOUT_MS),
      ...own,
    })
    if (found?.statusCode !== 200) return null
    const body = await new Response(found.stream).arrayBuffer()
    return { body: new Uint8Array(body), etag: strong(found.blob.etag) }
  }

  // The library repeats failed writes by itself, but not failed reads.
  const read = async (name: string): Promise<StoredDocument | null> => {
    checked(name)
    for (const pause of [200, 800]) {
      try {
        return await readOnce(name)
      } catch {
        await sleep(pause)
      }
    }
    return readOnce(name)
  }

  return {
    kind: "blob",
    read,
    write: (name, body) => save(name, body, { allowOverwrite: true }),
    async compareAndSwap(name, body, expected) {
      try {
        return await save(
          name,
          body,
          expected === null
            ? { allowOverwrite: false }
            : { allowOverwrite: true, ifMatch: expected }
        )
      } catch (error) {
        if (
          error instanceof BlobPreconditionFailedError ||
          error instanceof BlobNotFoundError
        )
          return null
        // "Already exists" has no error of its own, so look whether that was it.
        if (expected === null && (await read(name)) !== null) return null
        throw error
      }
    },
    async list(prefix, next) {
      const page = await list({
        prefix,
        cursor: next ?? undefined,
        abortSignal: AbortSignal.timeout(TIMEOUT_MS),
        ...own,
      })
      return {
        documents: page.blobs.map(({ pathname, etag }) => ({
          name: pathname,
          etag,
        })),
        next: page.hasMore ? (page.cursor ?? null) : null,
      }
    },
    async remove(names) {
      // One request takes a thousand names, and none for an empty list.
      for (const some of chunks(names.map(checked), 1_000))
        await del(some, {
          abortSignal: AbortSignal.timeout(TIMEOUT_MS),
          ...own,
        })
    },
  }
}

/**
 * A proxy that compresses an answer marks its ETag as weak (`W/"..."`), and a
 * conditional write only accepts the original. An empty one would silently turn a
 * conditional write into an unconditional one.
 */
function strong(etag: string): string {
  if (etag === "") throw new Error("The store sent no ETag.")
  return etag.replace(/^W\//, "")
}

/** For local development. The web app and the bot may share one folder. */
export function folderStore(root: string): DocumentStore {
  const pathOf = (name: string): string => join(root, checked(name))

  const read = async (name: string): Promise<StoredDocument | null> => {
    try {
      const body = new Uint8Array(await readFile(pathOf(name)))
      return { body, etag: createHash("sha256").update(body).digest("hex") }
    } catch (error) {
      if (codeOf(error) === "ENOENT") return null
      throw error
    }
  }

  /** Written next to the target and moved into place, so nobody ever reads half a document. */
  const replace = async (
    name: string,
    body: string | Uint8Array
  ): Promise<string> => {
    const bytes = toBytes(body)
    const temporary = `${pathOf(name)}.${randomUUID()}.tmp`
    await writeFile(temporary, bytes)
    await rename(temporary, pathOf(name))
    return createHash("sha256").update(bytes).digest("hex")
  }

  return {
    kind: "folder",
    read,
    write: (name, body) => locked(pathOf(name), () => replace(name, body)),
    compareAndSwap: (name, body, expected) =>
      locked(pathOf(name), async () =>
        ((await read(name))?.etag ?? null) === expected
          ? replace(name, body)
          : null
      ),
    async list(prefix) {
      await mkdir(root, { recursive: true })
      const names = (
        await readdir(root, { recursive: true, withFileTypes: true })
      )
        .filter((entry) => entry.isFile() && !entry.name.endsWith(".tmp"))
        .map((entry) =>
          join(entry.parentPath, entry.name)
            .slice(root.length + 1)
            .replaceAll(sep, "/")
        )
        .filter((name) => name.startsWith(prefix))
        .sort()
      const documents: { name: string; etag: string }[] = []
      for (const name of names) {
        const found = await read(name)
        if (found) documents.push({ name, etag: found.etag })
      }
      return { documents, next: null }
    },
    async remove(names) {
      for (const name of names) await rm(pathOf(name), { force: true })
    },
  }
}

/** Runs `work` while nobody else, in this process or another, holds the same path. */
async function locked<T>(path: string, work: () => Promise<T>): Promise<T> {
  const lock = `${path}.lock`
  await mkdir(dirname(path), { recursive: true })
  for (;;) {
    try {
      await mkdir(lock)
      break
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error
    }
    const since = await stat(lock).then(
      (found) => found.mtimeMs,
      () => null
    )
    // Nothing takes this long: whoever made the lock has died.
    if (since !== null && Date.now() - since > 10_000)
      await rmdir(lock).catch(() => undefined)
    await sleep(5 + Math.random() * 10)
  }
  try {
    return await work()
  } finally {
    await rmdir(lock)
  }
}

const codeOf = (error: unknown): unknown =>
  error instanceof Error && "code" in error ? error.code : null

export function memoryStore(): DocumentStore {
  const documents = new Map<string, StoredDocument>()
  let version = 0

  const save = (name: string, body: string | Uint8Array): string => {
    const etag = `"${++version}"`
    documents.set(checked(name), { body: toBytes(body), etag })
    return etag
  }

  return {
    kind: "memory",
    read(name) {
      const found = documents.get(checked(name))
      return Promise.resolve(
        found ? { body: toBytes(found.body), etag: found.etag } : null
      )
    },
    write: (name, body) => Promise.resolve(save(name, body)),
    compareAndSwap: (name, body, expected) =>
      Promise.resolve(
        (documents.get(name)?.etag ?? null) === expected
          ? save(name, body)
          : null
      ),
    list: (prefix) =>
      Promise.resolve({
        documents: [...documents]
          .filter(([name]) => name.startsWith(prefix))
          .map(([name, { etag }]) => ({ name, etag }))
          .sort((a, b) => (a.name < b.name ? -1 : 1)),
        next: null,
      }),
    remove(names) {
      for (const name of names) documents.delete(checked(name))
      return Promise.resolve()
    },
  }
}
