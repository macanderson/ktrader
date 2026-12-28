/**
 * A private S3 bucket as a place for finished files. It only ever adds, reads
 * and lists. The server's role in AWS may not delete, so `remove` fails there on
 * purpose: nothing on the server can take a second copy away.
 */
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"

import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  PutObjectCommand,
} from "@aws-sdk/client-s3"
import type { S3Client } from "@aws-sdk/client-s3"

import { checked, fileChecksum } from "./stores"
import type { FileStore } from "./stores"

/** S3 takes this many names in one request to delete. */
const DELETE_AT_ONCE = 1_000
/** A copy that hangs must not hold up the ones after it. An hour's file is small enough for this. */
const TIMEOUT_MS = 5 * 60_000

const base64 = (hex: string): string =>
  Buffer.from(hex, "hex").toString("base64")

export function s3Files(
  client: S3Client,
  bucket: string,
  folder = ""
): FileStore {
  const root = folder === "" ? "" : `${folder}/`
  const at = (name: string): { Bucket: string; Key: string } => ({
    Bucket: bucket,
    Key: root + checked(name),
  })
  const patience = (): { abortSignal: AbortSignal } => ({
    abortSignal: AbortSignal.timeout(TIMEOUT_MS),
  })

  /** Null when there is no such file. A bucket that does not exist is an error, not a missing file. */
  const open = async (
    name: string
  ): Promise<AsyncIterable<Uint8Array> | null> => {
    try {
      const { Body } = await client.send(
        new GetObjectCommand(at(name)),
        patience()
      )
      return (Body ?? null) as AsyncIterable<Uint8Array> | null
    } catch (error) {
      if (error instanceof NoSuchKey) return null
      throw error
    }
  }

  return {
    kind: "s3",
    label: `S3 bucket ${bucket}${folder === "" ? "" : `, folder ${folder}`}`,
    async putFile(name, path) {
      // S3 refuses the upload when what arrived does not have this checksum.
      const sum = await fileChecksum(path)
      await client.send(
        new PutObjectCommand({
          ...at(name),
          Body: createReadStream(path),
          ContentLength: (await stat(path)).size,
          ChecksumSHA256: base64(sum),
        }),
        patience()
      )
    },
    async put(name, body) {
      await client.send(
        new PutObjectCommand({
          ...at(name),
          Body: body,
          ChecksumSHA256: createHash("sha256").update(body).digest("base64"),
        }),
        patience()
      )
    },
    async read(name) {
      const body = await open(name)
      if (!body) return null
      const chunks: Uint8Array[] = []
      for await (const chunk of body) chunks.push(chunk)
      return new Uint8Array(Buffer.concat(chunks))
    },
    async checksum(name) {
      const body = await open(name)
      if (!body) return null
      // Hashed here from what the bucket really sends back. The ETag is not a checksum.
      const hash = createHash("sha256")
      for await (const chunk of body) hash.update(chunk)
      return hash.digest("hex")
    },
    async list(prefix) {
      const names: string[] = []
      let next: string | undefined
      do {
        const page = await client.send(
          new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: root + prefix,
            ContinuationToken: next,
          }),
          patience()
        )
        for (const { Key } of page.Contents ?? [])
          if (Key !== undefined) names.push(Key.slice(root.length))
        next = page.IsTruncated ? page.NextContinuationToken : undefined
      } while (next !== undefined)
      return names.sort()
    },
    async remove(names) {
      for (let from = 0; from < names.length; from += DELETE_AT_ONCE) {
        const { Errors } = await client.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: {
              Quiet: true,
              Objects: names
                .slice(from, from + DELETE_AT_ONCE)
                .map((name) => ({ Key: at(name).Key })),
            },
          }),
          patience()
        )
        const [first] = Errors ?? []
        if (first)
          throw new Error(
            `S3 did not delete ${Errors?.length ?? 0} files: ${first.Message ?? first.Code ?? "no reason given"}`
          )
      }
    },
  }
}
