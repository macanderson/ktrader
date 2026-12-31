/**
 * Documents in a private S3 bucket. Only `s3Store` in `blob.ts` may load this file, and
 * only with `import()`: the client for S3 is large, and most processes never need it.
 *
 * It relies on what AWS documents of S3: a read and a list see every write that ended
 * before them, a write can carry a condition, and a general purpose bucket lists in
 * name order. A directory bucket does not, so it cannot hold documents.
 */
import { createHash } from "node:crypto"
import { addAbortSignal, type Readable } from "node:stream"
import { buffer } from "node:stream/consumers"
import { setTimeout as sleep } from "node:timers/promises"

import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
  S3ServiceException,
} from "@aws-sdk/client-s3"

import type { DocumentStore, StoredDocument } from "./blob"
import { chunks } from "./rows"
import { checked, strong, TIMEOUT_MS, toBytes } from "./store-parts"

/** S3 takes this many names in one request to delete. */
const DELETE_AT_ONCE = 1_000
/** Before each further try of a read. */
const READ_PAUSES_MS = [200, 800]
/** Before each further try of a write that S3 refused because another one was under way. */
const CONFLICT_PAUSES_MS = [50, 200, 800]

/** The status of S3's answer. Null when there was none. */
const statusOf = (error: unknown): number | null =>
  error instanceof S3ServiceException
    ? (error.$metadata.httpStatusCode ?? null)
    : null

/** By its code and not by its status: a bucket that is not there is a 404 too, and has to be an error. */
const isMissing = (error: unknown): boolean =>
  error instanceof S3ServiceException && error.name === "NoSuchKey"

const patience = (): { abortSignal: AbortSignal } => ({
  abortSignal: AbortSignal.timeout(TIMEOUT_MS),
})

/** `settings` is for tests. Without credentials in it, the client takes those of the machine's role. */
export function s3Documents(
  bucket: string,
  region: string,
  settings: S3ClientConfig = {}
): DocumentStore {
  // The client repeats by itself what S3 did not answer, or answered with 5xx.
  const client = new S3Client({ region, maxAttempts: 3, ...settings })
  const at = (name: string): { Bucket: string; Key: string } => ({
    Bucket: bucket,
    Key: checked(name),
  })

  const readOnce = async (name: string): Promise<StoredDocument | null> => {
    const limit = patience()
    try {
      const { Body, ETag } = await client.send(
        new GetObjectCommand(at(name)),
        limit
      )
      // The client stops watching the signal once the headers are there, and the body can still hang.
      const body = await buffer(
        addAbortSignal(limit.abortSignal, Body as Readable)
      )
      return { body: new Uint8Array(body), etag: strong(ETag ?? "") }
    } catch (error) {
      if (isMissing(error)) return null
      throw error
    }
  }

  // The client does not repeat a read whose body broke off.
  const read = async (name: string): Promise<StoredDocument | null> => {
    checked(name)
    for (const pause of READ_PAUSES_MS) {
      try {
        return await readOnce(name)
      } catch (error) {
        const status = statusOf(error)
        // Refused, and asking again changes nothing.
        if (status !== null && status >= 400 && status < 500) throw error
        await sleep(pause)
      }
    }
    return readOnce(name)
  }

  const putOnce = async (
    name: string,
    bytes: Uint8Array,
    condition: { IfMatch?: string; IfNoneMatch?: "*" }
  ): Promise<string> => {
    const { ETag } = await client.send(
      new PutObjectCommand({
        ...at(name),
        Body: bytes,
        // S3 refuses what arrives damaged.
        ChecksumSHA256: createHash("sha256").update(bytes).digest("base64"),
        ...condition,
      }),
      patience()
    )
    return strong(ETag ?? "")
  }

  /** A 409 says that nothing was written, so the same write can be sent again, with its condition. */
  const put: typeof putOnce = async (name, bytes, condition) => {
    for (const pause of CONFLICT_PAUSES_MS) {
      try {
        return await putOnce(name, bytes, condition)
      } catch (error) {
        if (statusOf(error) !== 409) throw error
        await sleep(pause)
      }
    }
    return putOnce(name, bytes, condition)
  }

  return {
    kind: "s3",
    read,
    write: (name, body) => put(name, toBytes(body), {}),
    async compareAndSwap(name, body, expected) {
      try {
        return await put(
          name,
          toBytes(body),
          expected === null ? { IfNoneMatch: "*" } : { IfMatch: expected }
        )
      } catch (error) {
        // 412: another version is there. That can be this very write, when the answer to it
        // got lost and the client sent it again. Missing: somebody removed the expected one.
        // 409 to the last: others write this name all the time, and one of them was first.
        if (
          isMissing(error) ||
          statusOf(error) === 412 ||
          statusOf(error) === 409
        )
          return null
        throw error
      }
    },
    async list(prefix, next) {
      const page = await client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          ContinuationToken: next ?? undefined,
        }),
        patience()
      )
      return {
        documents: (page.Contents ?? []).map(({ Key = "", ETag = "" }) => ({
          name: Key,
          etag: strong(ETag),
        })),
        next: page.IsTruncated ? (page.NextContinuationToken ?? null) : null,
      }
    },
    async remove(names) {
      for (const some of chunks(names.map(checked), DELETE_AT_ONCE)) {
        const { Errors = [] } = await client.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: { Quiet: true, Objects: some.map((Key) => ({ Key })) },
          }),
          patience()
        )
        // The answer is a 200 even when S3 kept every one of them.
        const [first] = Errors
        if (first)
          throw new Error(
            `S3 did not delete ${Errors.length} documents: ${first.Message ?? first.Code ?? "no reason given"}`
          )
      }
    },
  }
}
