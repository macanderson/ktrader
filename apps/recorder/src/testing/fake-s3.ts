/**
 * S3 as far as the recorder uses it: put, get, list and delete, in memory. The
 * real client talks to it, so its requests and the answers' XML are part of the
 * tests. Only the network is left out.
 */
import { createHash } from "node:crypto"
import { Readable } from "node:stream"

import { S3Client } from "@aws-sdk/client-s3"

interface Request {
  method: string
  path: string
  query?: Record<string, string | string[] | null>
  headers: Record<string, string>
  body?: unknown
}

export interface FakeS3 {
  client: S3Client
  /** What the bucket holds, by key. */
  files: Map<string, Uint8Array>
}

const REGION = "us-east-2"

const escaped = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")

async function bytesOf(body: unknown): Promise<Buffer> {
  if (body === undefined || body === null) return Buffer.alloc(0)
  if (typeof body === "string" || body instanceof Uint8Array)
    return Buffer.from(body as Uint8Array)
  const chunks: Uint8Array[] = []
  for await (const chunk of body as AsyncIterable<Uint8Array>)
    chunks.push(chunk)
  return Buffer.concat(chunks)
}

export function fakeS3(
  bucket: string,
  /** `page`: names on one page of a list. `damages`: every upload arrives with a wrong byte. */
  { page = 1_000, damages = false }: { page?: number; damages?: boolean } = {}
): FakeS3 {
  const files = new Map<string, Uint8Array>()

  const answer = (status: number, body: string | Uint8Array = "") => ({
    response: {
      statusCode: status,
      headers: { "content-type": "application/xml" } as Record<string, string>,
      body: Readable.from([Buffer.from(body as Uint8Array)]),
    },
  })
  const failure = (status: number, code: string) =>
    answer(
      status,
      `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`
    )

  const handle = async (request: Request) => {
    const [, asked = "", ...rest] = request.path.split("/")
    const key = decodeURIComponent(rest.join("/"))
    const query = request.query ?? {}
    if (asked !== bucket) return failure(404, "NoSuchBucket")
    if (request.method === "PUT") {
      const body = await bytesOf(request.body)
      if (damages) body.writeUInt8(body.readUInt8(0) ^ 1, 0)
      const sum = createHash("sha256").update(body).digest("base64")
      if (request.headers["x-amz-checksum-sha256"] !== sum)
        return failure(400, "BadDigest")
      files.set(key, new Uint8Array(body))
      return answer(200)
    }
    if (request.method === "POST" && "delete" in query) {
      const xml = (await bytesOf(request.body)).toString()
      for (const [, name = ""] of xml.matchAll(/<Key>([^<]*)<\/Key>/g))
        files.delete(name)
      return answer(200, "<DeleteResult></DeleteResult>")
    }
    if (request.method === "GET" && key === "") {
      const prefix = String(query.prefix ?? "")
      const from = Number(query["continuation-token"] ?? 0)
      const all = [...files.keys()]
        .filter((name) => name.startsWith(prefix))
        .sort()
      const more = from + page < all.length
      return answer(
        200,
        `<ListBucketResult><IsTruncated>${more}</IsTruncated>${
          more
            ? `<NextContinuationToken>${from + page}</NextContinuationToken>`
            : ""
        }${all
          .slice(from, from + page)
          .map((name) => `<Contents><Key>${escaped(name)}</Key></Contents>`)
          .join("")}</ListBucketResult>`
      )
    }
    const found = files.get(key)
    return found ? answer(200, found) : failure(404, "NoSuchKey")
  }

  const client = new S3Client({
    region: REGION,
    forcePathStyle: true,
    maxAttempts: 1,
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
    requestHandler: { handle } as never,
  })
  return { client, files }
}
