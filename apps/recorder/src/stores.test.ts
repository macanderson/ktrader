import { readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { blobStore, folderStore, memoryStore } from "@ktrader/db/blob"
import { createBlobService, TEST_TOKEN } from "@ktrader/db/testing/blob-service"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  documentFiles,
  fileChecksum,
  folderFiles,
  openStore,
  sha256,
  StoreSettingError,
} from "./stores"
import type { FileStore } from "./stores"
import { cleanFolders, tempFolder } from "./testing/files"

beforeEach(() => {
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", TEST_TOKEN)
  vi.stubGlobal("fetch", createBlobService().fetch)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  cleanFolders()
})

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const NAME = "recordings/2026-12-28/2026-12-28T15.KXBTCD.ndjson.gz"

describe.each([
  ["folder", () => folderFiles(tempFolder())],
  ["blob", () => documentFiles(blobStore())],
  ["memory", () => documentFiles(memoryStore())],
])("a %s store", (kind, open) => {
  let store: FileStore
  beforeEach(() => {
    store = open()
  })

  it("says what it is, without a secret", () => {
    expect(store.kind).toBe(kind)
    expect(store.label).not.toContain(TEST_TOKEN)
  })

  it("keeps a file from this machine and reads its checksum back", async () => {
    const source = join(tempFolder(), "hour.gz")
    writeFileSync(source, "an hour of data")
    await store.putFile(NAME, source)
    expect(await store.read(NAME)).toEqual(bytes("an hour of data"))
    expect(await store.checksum(NAME)).toBe(sha256(bytes("an hour of data")))
    expect(await store.checksum(NAME)).toBe(await fileChecksum(source))
  })

  it("replaces what was there", async () => {
    await store.put(NAME, bytes("old"))
    await store.put(NAME, bytes("new"))
    expect(await store.read(NAME)).toEqual(bytes("new"))
  })

  it("knows nothing about a file it does not have", async () => {
    expect(await store.read(NAME)).toBeNull()
    expect(await store.checksum(NAME)).toBeNull()
    await store.remove([NAME])
  })

  it("lists names by prefix, in order", async () => {
    const names = [
      "recordings/2026-12-29/manifest.json",
      "recordings/2026-12-28/2026-12-28T16.SPOT.ndjson.gz",
      "recordings/2026-12-28/2026-12-28T15.SPOT.ndjson.gz",
    ]
    for (const name of names) await store.put(name, bytes(name))
    expect(await store.list("recordings/2026-12-28/")).toEqual([
      names[2],
      names[1],
    ])
    expect(await store.list("recordings/")).toHaveLength(3)
    expect(await store.list("nothing/")).toEqual([])
  })

  it("removes files", async () => {
    await store.put(NAME, bytes("x"))
    await store.remove([NAME])
    expect(await store.read(NAME)).toBeNull()
  })

  it.each(["../escape", "/etc/passwd", "a//b", "a/./b", "", ".hidden"])(
    "refuses the name %j",
    async (name) => {
      await expect(store.put(name, bytes("x"))).rejects.toThrow()
    }
  )
})

describe("a folder store", () => {
  it("never shows half a file: it is written beside the target and moved into place", async () => {
    const root = tempFolder()
    const store = folderFiles(root)
    await store.put(NAME, bytes("whole"))
    expect(readdirSync(join(root, "recordings/2026-12-28"))).toEqual([
      "2026-12-28T15.KXBTCD.ndjson.gz",
    ])
  })

  it("leaves nothing behind when the source is missing", async () => {
    const root = tempFolder()
    const store = folderFiles(root)
    await expect(store.putFile(NAME, join(root, "missing"))).rejects.toThrow(
      "ENOENT"
    )
    expect(await store.list("")).toEqual([])
  })
})

describe("the project's document store as a place for files", () => {
  it("is not used for folders, which it would read whole", () => {
    expect(() => documentFiles(folderStore(tempFolder()))).toThrow(
      "Use folderFiles"
    )
  })
})

describe("the store settings", () => {
  const env = { BLOB_READ_WRITE_TOKEN: TEST_TOKEN }

  it("opens a folder, the Blob store or memory", () => {
    const folder = tempFolder()
    expect(openStore(`folder:${folder}`, "RECORDER_PRIMARY", {})).toMatchObject(
      { kind: "folder", label: `folder ${folder}` }
    )
    expect(openStore("blob", "RECORDER_PRIMARY", env)?.kind).toBe("blob")
    expect(openStore(" memory ", "RECORDER_PRIMARY", {})?.kind).toBe("memory")
  })

  it("reads none as no store", () => {
    expect(openStore("none", "RECORDER_SECOND_COPY", {})).toBeNull()
  })

  it.each([
    [undefined, "RECORDER_PRIMARY is not set"],
    ["", "RECORDER_PRIMARY is not set"],
    ["s3://bucket", "is not a place to keep files"],
    ["folder:relative/path", "must be a full path"],
    ["blob", "BLOB_READ_WRITE_TOKEN is not set"],
  ])("explains what to set for %j", (setting, message) => {
    const open = (): unknown => openStore(setting, "RECORDER_PRIMARY", {})
    expect(open).toThrow(StoreSettingError)
    expect(open).toThrow(message)
  })
})
