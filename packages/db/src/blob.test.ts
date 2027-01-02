import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  blobStore,
  DocumentsSettingError,
  type DocumentStore,
  folderStore,
  memoryStore,
  openDocuments,
  s3Store,
} from "./blob"
import {
  type BlobService,
  createBlobService,
  TEST_TOKEN,
} from "./testing/blob-service"
import { fakeS3 } from "./testing/fake-s3"

let folder: string
let service: BlobService

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "documents-"))
  service = createBlobService()
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", TEST_TOKEN)
  vi.stubGlobal("fetch", service.fetch)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await rm(folder, { recursive: true, force: true })
})

const text = async (store: DocumentStore, name: string) => {
  const found = await store.read(name)
  return found && new TextDecoder().decode(found.body)
}

const BUCKET = "documents-test"
const REGION = "us-east-2"

describe.each([
  ["s3", () => s3Store(BUCKET, REGION, fakeS3(BUCKET, { page: 3 }).settings)],
  ["blob", blobStore],
  ["folder", () => folderStore(folder)],
  ["memory", memoryStore],
])("a %s store", (kind, open) => {
  let store: DocumentStore
  beforeEach(() => {
    store = open()
  })

  it("says what it is", () => {
    expect(store.kind).toBe(kind)
  })

  it("reads back the newest version of what was written, byte for byte", async () => {
    expect(await store.read("a/b.json")).toBe(null)
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i)
    const first = await store.write("a/b.json", bytes)
    expect(await store.read("a/b.json")).toEqual({ body: bytes, etag: first })

    const second = await store.write("a/b.json", "Größe 5 ¢")
    expect(second).not.toBe(first)
    expect((await store.read("a/b.json"))?.etag).toBe(second)
    expect(await text(store, "a/b.json")).toBe("Größe 5 ¢")
  })

  it("does not share memory with whoever wrote or read a document", async () => {
    const written = Buffer.from("one")
    await store.write("doc", written)
    written.fill("x")
    ;(await store.read("doc"))?.body.fill(0)
    expect(await text(store, "doc")).toBe("one")
  })

  it("swaps only the version it was told about", async () => {
    expect(await store.compareAndSwap("doc", "x", '"unknown"')).toBe(null)
    expect(await store.read("doc")).toBe(null)

    const first = await store.compareAndSwap("doc", "one", null)
    expect(first).not.toBe(null)
    expect(await store.compareAndSwap("doc", "again", null)).toBe(null)

    const second = await store.compareAndSwap("doc", "two", first)
    expect(second).not.toBe(null)
    expect(await store.compareAndSwap("doc", "late", first)).toBe(null)
    expect(await text(store, "doc")).toBe("two")
    expect((await store.read("doc"))?.etag).toBe(second)
  })

  it("loses nothing when many change the same document at once", async () => {
    const addOne = async () => {
      for (;;) {
        const saved = await store.read("count")
        const count = saved ? Number(new TextDecoder().decode(saved.body)) : 0
        const etag = saved?.etag ?? null
        if (await store.compareAndSwap("count", String(count + 1), etag)) return
      }
    }
    await Promise.all(Array.from({ length: 12 }, addOne))
    expect(await text(store, "count")).toBe("12")
  })

  it("lists by prefix in name order, with the ETags that reading gives", async () => {
    const names = ["j/2/b", "j/1/z", "j/1/a", "j/10/a", "j/2/a", "k/1"]
    for (const name of names) await store.write(name, name)

    const found: { name: string; etag: string }[] = []
    let next: string | null = null
    do {
      const page = await store.list("j/", next)
      found.push(...page.documents)
      next = page.next
    } while (next !== null)

    expect(found.map((d) => d.name)).toEqual(
      names.filter((name) => name.startsWith("j/")).sort()
    )
    for (const { name, etag } of found)
      expect((await store.read(name))?.etag).toBe(etag)
    expect((await store.list("nothing/")).documents).toEqual([])
  })

  it("removes documents, and does not mind names that are gone", async () => {
    await store.write("a/1", "1")
    await store.write("a/2", "2")
    await store.remove(["a/1", "a/none"])
    await store.remove([])
    expect((await store.list("a/")).documents.map((d) => d.name)).toEqual([
      "a/2",
    ])
  })

  it("refuses names that could lead somewhere else", async () => {
    for (const name of [
      "",
      "/a",
      "a/",
      "a//b",
      "../a",
      "a/../b",
      ".env",
      "a b",
      "a?b",
      "a\\b",
      "a\n",
    ]) {
      await expect(
        (async () => store.write(name, "x"))(),
        JSON.stringify(name)
      ).rejects.toThrow("not a document name")
      await expect((async () => store.read(name))()).rejects.toThrow()
      await expect(
        (async () => store.compareAndSwap(name, "x", null))()
      ).rejects.toThrow()
      await expect((async () => store.remove([name]))()).rejects.toThrow()
    }
  })
})

describe("the blob store on a bad connection", () => {
  it("reads again when a read fails", async () => {
    const store = blobStore()
    await store.write("doc", "one")
    service.failNext("request")
    expect(await text(store, "doc")).toBe("one")
  })

  it("reports a write that arrived but was not confirmed as a lost race", async () => {
    const store = blobStore()
    service.failNext("answer")
    expect(await store.compareAndSwap("doc", "one", null)).toBe(null)
    expect(await text(store, "doc")).toBe("one")

    const etag = (await store.read("doc"))?.etag ?? null
    service.failNext("answer")
    expect(await store.compareAndSwap("doc", "two", etag)).toBe(null)
    expect(await text(store, "doc")).toBe("two")
  }, 15_000)

  it("does not take a refused key for a lost race", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", `${TEST_TOKEN}x`)
    await expect(blobStore().compareAndSwap("doc", "x", null)).rejects.toThrow()
  }, 15_000)
})

describe("a blob store with a token of its own", () => {
  it("uses that token for every call, not the deployment's", async () => {
    // The deployment's own token would be refused.
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", `${TEST_TOKEN}x`)
    const store = blobStore(TEST_TOKEN)
    const etag = await store.write("second/doc", "one")
    expect(await text(store, "second/doc")).toBe("one")
    expect(await store.compareAndSwap("second/doc", "two", etag)).not.toBe(null)
    expect(await store.compareAndSwap("second/new", "x", null)).not.toBe(null)
    expect(
      (await store.list("second/")).documents.map(({ name }) => name)
    ).toEqual(["second/doc", "second/new"])
    await store.remove(["second/doc", "second/new"])
    expect(await store.read("second/doc")).toBe(null)
  }, 15_000)
})

describe("the folder store", () => {
  it("ignores half-written files and takes over a lock that was left behind", async () => {
    await mkdir(join(folder, "doc.lock"), { recursive: true })
    await utimes(join(folder, "doc.lock"), 0, 0)
    await writeFile(join(folder, "doc.1234.tmp"), "half")
    const store = folderStore(folder)
    await store.write("doc", "whole")
    expect((await store.list("")).documents.map((d) => d.name)).toEqual(["doc"])
    expect((await readdir(folder)).sort()).toEqual(["doc", "doc.1234.tmp"])
  })

  it("lists while others write, whose locks come and go", async () => {
    const store = folderStore(folder)
    await store.write("bot/doc", "0")
    let isOver = false
    const writing = Promise.all(
      Array.from({ length: 8 }, async (_, at) => {
        while (!isOver) await store.write(`bot/${at}/doc`, "x")
      })
    )
    try {
      for (let round = 0; round < 150; round++)
        expect(
          (await store.list("bot/doc")).documents.map(({ name }) => name)
        ).toEqual(["bot/doc"])
    } finally {
      isOver = true
      await writing
    }
  })
})

describe("openDocuments", () => {
  it("takes the bucket when there is one, also next to a Blob store", () => {
    const bucket = { DOCUMENTS_BUCKET: BUCKET, AWS_REGION: REGION }
    expect(openDocuments(bucket).kind).toBe("s3")
    expect(
      openDocuments({
        ...bucket,
        BLOB_STORE_ID: "store_x",
        BLOB_READ_WRITE_TOKEN: "x",
      }).kind
    ).toBe("s3")
  })

  it("picks as before without a bucket, also on a machine in AWS", () => {
    for (const DOCUMENTS_BUCKET of [undefined, "", " "]) {
      const env = { DOCUMENTS_BUCKET, AWS_REGION: REGION }
      expect(openDocuments({ ...env, BLOB_STORE_ID: "store_x" }).kind).toBe(
        "blob"
      )
      expect(openDocuments({ ...env, NODE_ENV: "production" }).kind).toBe(
        "memory"
      )
      expect(openDocuments({ ...env, NODE_ENV: "development" }).kind).toBe(
        "folder"
      )
    }
  })

  it("never goes on with the Blob store when the bucket is set wrongly", () => {
    const blob = { BLOB_STORE_ID: "store_x" }
    const without = (): unknown =>
      openDocuments({ ...blob, DOCUMENTS_BUCKET: BUCKET })
    expect(without).toThrow(DocumentsSettingError)
    expect(without).toThrow("AWS_REGION is not")
    for (const DOCUMENTS_BUCKET of [
      "s3://bucket",
      "My_Bucket",
      "bucket/folder",
    ])
      expect(() =>
        openDocuments({ ...blob, DOCUMENTS_BUCKET, AWS_REGION: REGION })
      ).toThrow(DocumentsSettingError)
  })

  it("takes the Blob store whichever way it was set up", () => {
    expect(openDocuments({ BLOB_STORE_ID: "store_x" }).kind).toBe("blob")
    expect(openDocuments({ BLOB_READ_WRITE_TOKEN: "x" }).kind).toBe("blob")
  })

  it("keeps documents in a folder while developing", () => {
    expect(openDocuments({ NODE_ENV: "development" }).kind).toBe("folder")
    expect(openDocuments({}).kind).toBe("folder")
  })

  it("falls back to memory where nothing on disk would last", () => {
    expect(openDocuments({ NODE_ENV: "production" }).kind).toBe("memory")
    expect(openDocuments({ NODE_ENV: "test" }).kind).toBe("memory")
    expect(
      openDocuments({ NODE_ENV: "development", VERCEL: "1", BLOB_STORE_ID: "" })
        .kind
    ).toBe("memory")
  })
})
