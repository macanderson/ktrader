import { readdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { blobStore, folderStore, memoryStore, s3Store } from "@ktrader/db/blob"
import { createBlobService, TEST_TOKEN } from "@ktrader/db/testing/blob-service"
import { fakeS3 } from "@ktrader/db/testing/fake-s3"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { openStore, StoreSettingError } from "./open-store"
import { s3Files } from "./s3"
import { documentFiles, fileChecksum, folderFiles, sha256 } from "./stores"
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
  ["s3", () => s3Files(fakeS3("recordings-test").client, "recordings-test")],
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

describe("an S3 store", () => {
  it("keeps to its folder in the bucket, and names files without it", async () => {
    const s3 = fakeS3("recordings-test")
    const trial = s3Files(s3.client, "recordings-test", "trial")
    const live = s3Files(s3.client, "recordings-test")
    await trial.put(NAME, bytes("on trial"))
    await live.put(NAME, bytes("live"))
    expect([...s3.files.keys()].sort()).toEqual([NAME, `trial/${NAME}`])
    expect(await trial.list("recordings/")).toEqual([NAME])
    expect(await trial.read(NAME)).toEqual(bytes("on trial"))
    expect(trial.label).toBe("S3 bucket recordings-test, folder trial")
  })

  it("lists more names than fit on one page", async () => {
    const s3 = fakeS3("recordings-test", { page: 2 })
    const store = s3Files(s3.client, "recordings-test")
    const names = ["a", "b", "c", "d", "e"].map((one) => `recordings/${one}`)
    for (const name of names) await store.put(name, bytes(name))
    expect(await store.list("recordings/")).toEqual(names)
  })

  it("sends the checksum along, so that S3 refuses a file that arrives damaged", async () => {
    const s3 = fakeS3("recordings-test", { damages: true })
    const store = s3Files(s3.client, "recordings-test")
    const source = join(tempFolder(), "hour.gz")
    writeFileSync(source, "an hour of data")
    await expect(store.putFile(NAME, source)).rejects.toThrow()
    await expect(store.put(NAME, bytes("x"))).rejects.toThrow()
    expect(s3.files.size).toBe(0)
  })

  it("does not take a bucket that is not there for a missing file", async () => {
    const store = s3Files(fakeS3("recordings-test").client, "another-bucket")
    await expect(store.read(NAME)).rejects.toThrow()
    await expect(store.checksum(NAME)).rejects.toThrow()
  })
})

describe("the project's document store as a place for files", () => {
  it("says that it is a bucket when it is one", () => {
    const { settings } = fakeS3("documents-test")
    expect(
      documentFiles(s3Store("documents-test", "us-east-2", settings))
    ).toMatchObject({ kind: "s3", label: "private S3 bucket" })
  })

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

  it("opens a bucket in S3, with or without a folder in it", () => {
    const aws = { AWS_REGION: "us-east-2" }
    expect(
      openStore("s3:my-bucket", "RECORDER_SECOND_COPY", aws)
    ).toMatchObject({ kind: "s3", label: "S3 bucket my-bucket" })
    expect(
      openStore("s3:my-bucket/trial/", "RECORDER_SECOND_COPY", aws)?.label
    ).toBe("S3 bucket my-bucket, folder trial")
    expect(() => openStore("s3:my-bucket", "RECORDER_SECOND_COPY", {})).toThrow(
      "AWS_REGION is not set"
    )
    for (const wrong of ["s3:", "s3:My_Bucket", "s3:my-bucket/../up"])
      expect(() => openStore(wrong, "RECORDER_SECOND_COPY", aws)).toThrow(
        "is not a place in S3"
      )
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
