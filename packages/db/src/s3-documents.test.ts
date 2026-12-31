/** What is special about S3. What every store has to do is in `blob.test.ts`, and S3 is one of them there. */
import { afterEach, describe, expect, it, vi } from "vitest"

import type { DocumentStore } from "./blob"
import { s3Documents } from "./s3-documents"
import { type FakeS3, fakeS3 } from "./testing/fake-s3"

const BUCKET = "documents-test"
const REGION = "us-east-2"

function setup(): { s3: FakeS3; store: DocumentStore } {
  const s3 = fakeS3(BUCKET)
  return { s3, store: s3Documents(BUCKET, REGION, s3.settings) }
}
const textIn = ({ files }: FakeS3, name: string): string =>
  new TextDecoder().decode(files.get(name))
const text = async (store: DocumentStore, name: string) =>
  new TextDecoder().decode((await store.read(name))?.body)

/** Lets every request give up at once, in place of after ten seconds. */
function impatient(): void {
  const timeout = AbortSignal.timeout.bind(AbortSignal)
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout(20))
}
afterEach(() => {
  vi.restoreAllMocks()
})

describe("a read from S3", () => {
  it.each(["request", "answer", "body"] as const)(
    "is asked again when the connection breaks: %s",
    async (failure) => {
      const { s3, store } = setup()
      await store.write("doc", "one")
      s3.failures.push(failure)
      expect(await text(store, "doc")).toBe("one")
    }
  )

  it.each(["hang", "hanging body"] as const)(
    "is given up and asked again when nothing comes: %s",
    async (failure) => {
      const { s3, store } = setup()
      await store.write("doc", "one")
      s3.failures.push(failure)
      impatient()
      expect(await text(store, "doc")).toBe("one")
    }
  )

  it("ends with an error when nothing ever comes", async () => {
    const { s3, store } = setup()
    impatient()
    s3.failures.push("hang", "hang", "hang")
    await expect(store.read("doc")).rejects.toThrow()
    expect(s3.requests).toHaveLength(3)
  })

  it("is an error and no missing document when the bucket is not there, at once", async () => {
    const { settings, requests } = fakeS3("another-bucket")
    const store = s3Documents(BUCKET, REGION, settings)
    await expect(store.read("doc")).rejects.toThrow("NoSuchBucket")
    expect(requests).toHaveLength(1)
  })
})

describe("a conditional write to S3", () => {
  it("that arrived but was not confirmed reads as a lost race", async () => {
    const { s3, store } = setup()
    s3.failures.push("answer")
    expect(await store.compareAndSwap("doc", "one", null)).toBe(null)
    expect(textIn(s3, "doc")).toBe("one")

    const etag = (await store.read("doc"))?.etag ?? null
    s3.failures.push("answer")
    expect(await store.compareAndSwap("doc", "two", etag)).toBe(null)
    expect(textIn(s3, "doc")).toBe("two")
  })

  it("that never arrived is sent again", async () => {
    const { s3, store } = setup()
    s3.failures.push("request")
    const etag = await store.compareAndSwap("doc", "one", null)
    expect(etag).not.toBe(null)
    expect((await store.read("doc"))?.etag).toBe(etag)
  })

  it("is sent again with its condition after a conflict", async () => {
    const { s3, store } = setup()
    s3.failures.push("conflict")
    const etag = await store.compareAndSwap("doc", "one", null)
    expect(etag).not.toBe(null)

    await store.write("doc", "of somebody else")
    s3.failures.push("conflict")
    expect(await store.compareAndSwap("doc", "two", etag)).toBe(null)
    s3.failures.push("conflict")
    expect(await store.compareAndSwap("doc", "two", null)).toBe(null)
    expect(textIn(s3, "doc")).toBe("of somebody else")
  })

  it("reads as a lost race when the conflicts do not end", async () => {
    const { s3, store } = setup()
    s3.failures.push("conflict", "conflict", "conflict", "conflict")
    expect(await store.compareAndSwap("doc", "one", null)).toBe(null)
    expect(s3.requests).toHaveLength(4)
    expect(s3.files.size).toBe(0)
  })

  it("reads as a lost race when the expected version was removed", async () => {
    const { s3, store } = setup()
    const etag = await store.write("doc", "one")
    await store.remove(["doc"])
    expect(await store.compareAndSwap("doc", "two", etag)).toBe(null)
    expect(s3.files.size).toBe(0)
  })

  it("does not take a missing bucket, a refusal or silence for a lost race", async () => {
    const elsewhere = s3Documents(BUCKET, REGION, fakeS3("other-one").settings)
    await expect(elsewhere.compareAndSwap("doc", "x", null)).rejects.toThrow()
    await expect(elsewhere.compareAndSwap("doc", "x", '"1"')).rejects.toThrow()

    const damaged = s3Documents(
      BUCKET,
      REGION,
      fakeS3(BUCKET, { damages: true }).settings
    )
    await expect(damaged.compareAndSwap("doc", "x", null)).rejects.toThrow()

    const { s3, store } = setup()
    impatient()
    s3.failures.push("hang")
    await expect(store.compareAndSwap("doc", "x", null)).rejects.toThrow()
  })
})

describe("a plain write to S3", () => {
  it("is sent again after a conflict, and is an error when they do not end", async () => {
    const { s3, store } = setup()
    s3.failures.push("conflict")
    await store.write("doc", "one")
    expect(textIn(s3, "doc")).toBe("one")
    s3.failures.push("conflict", "conflict", "conflict", "conflict")
    await expect(store.write("doc", "two")).rejects.toThrow()
    expect(textIn(s3, "doc")).toBe("one")
  })
})

describe("a removal from S3", () => {
  it("takes a thousand names in one request", async () => {
    const { s3, store } = setup()
    const names = Array.from({ length: 1_001 }, (_, i) => `doc/${i}`)
    for (const name of names) s3.files.set(name, new Uint8Array())
    await store.remove(names)
    expect(s3.files.size).toBe(0)
    expect(s3.requests).toHaveLength(2)
  })

  it("is an error when S3 kept a document, although it answers with 200", async () => {
    const { s3, store } = setup()
    await store.write("doc", "one")
    s3.kept.add("doc")
    await expect(store.remove(["doc"])).rejects.toThrow(
      "S3 did not delete 1 documents: AccessDenied"
    )
  })
})

describe("the client for S3", () => {
  it("is loaded with the first request to a bucket, and never for another store", async () => {
    let isLoaded = false
    vi.resetModules()
    vi.doMock("./s3-documents", async (original) => {
      isLoaded = true
      return await original<object>()
    })
    try {
      const { openDocuments, s3Store } = await import("./blob")
      await openDocuments({ NODE_ENV: "production" }).read("doc")
      const { settings } = fakeS3(BUCKET)
      const store = s3Store(BUCKET, REGION, settings)
      expect(isLoaded).toBe(false)

      const body = Buffer.from("one")
      const written = store.write("doc", body)
      // The caller has its memory back at once, although the client is still loading.
      body.fill("x")
      await written
      expect(isLoaded).toBe(true)
      expect(await text(store, "doc")).toBe("one")
    } finally {
      vi.doUnmock("./s3-documents")
      vi.resetModules()
    }
  })
})
