/**
 * S3 as far as ktrader uses it: put, get, list and delete, in memory, with
 * the conditions of a write and with every older version. The real client talks to it, so its requests and the
 * answers' XML are part of the tests. Only the network is left out.
 */
import { createHash } from "node:crypto"
import { Readable } from "node:stream"

import { S3Client, type S3ClientConfig } from "@aws-sdk/client-s3"

interface Request {
  method: string
  path: string
  query?: Record<string, string | string[] | null>
  headers: Record<string, string>
  body?: unknown
}

/**
 * What goes wrong with one request. "request": it never arrives. "answer": S3 does it, but
 * the answer gets lost. "conflict": a 409, as while another write of the name is under way.
 * "body": the answer breaks off. "hang" and "hanging body": nothing more ever comes.
 */
export type S3Failure =
  "request" | "answer" | "conflict" | "body" | "hang" | "hanging body"

export interface FakeS3 {
  client: S3Client
  /** For a client that somebody else makes. */
  settings: S3ClientConfig
  /** What the next requests meet, in order. */
  failures: S3Failure[]
  /** Requests so far, as "PUT name", "GET name", "GET " for a list and "POST " for a removal. */
  requests: string[]
  /** What the bucket holds, by key. */
  files: Map<string, Uint8Array>
  /** Keys that nobody may delete. */
  kept: Set<string>
}

/** One version in the bucket. Without a body it is the mark of a deletion. */
interface FakeVersion {
  key: string
  id: string
  ts: number
  body: Uint8Array | null
}

const REGION = "us-east-2"

const escaped = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;")

/** As S3 makes it for a file that arrives in one piece. */
const etagOf = (body: Uint8Array): string =>
  `"${createHash("md5").update(body).digest("hex")}"`

/** What Node throws when a connection breaks. */
const broken = (): Error =>
  Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })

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
  /** `page`: names on one page of a list. `damages`: every upload arrives with a wrong byte. `now`: what S3 dates versions by. */
  {
    page = 1_000,
    damages = false,
    now = Date.now,
  }: { page?: number; damages?: boolean; now?: () => number } = {}
): FakeS3 {
  const files = new Map<string, Uint8Array>()
  const kept = new Set<string>()
  const failures: S3Failure[] = []
  const requests: string[] = []
  /** Newest first. */
  const versions: FakeVersion[] = []
  const keep = (key: string, body: Uint8Array | null): void => {
    if (body === null) files.delete(key)
    else files.set(key, body)
    versions.unshift({ key, id: `v${versions.length + 1}`, ts: now(), body })
  }
  /** As S3 lists them: by name, each from its newest version on, deletions in elements of their own. */
  const listVersions = (query: NonNullable<Request["query"]>): string => {
    const all = versions
      .filter(({ key }) => key.startsWith(String(query.prefix ?? "")))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    const from =
      all.findIndex(({ id }) => id === query["version-id-marker"]) + 1
    const last = all[from + page - 1]
    const more =
      last && from + page < all.length
        ? `<IsTruncated>true</IsTruncated><NextKeyMarker>${escaped(last.key)}</NextKeyMarker><NextVersionIdMarker>${last.id}</NextVersionIdMarker>`
        : "<IsTruncated>false</IsTruncated>"
    const items = all.slice(from, from + page).map(({ key, id, ts, body }) => {
      const isLatest = versions.find((one) => one.key === key)?.id === id
      // S3 dates by the second.
      const date = new Date(Math.floor(ts / 1_000) * 1_000).toISOString()
      const about = `<Key>${escaped(key)}</Key><VersionId>${id}</VersionId><IsLatest>${isLatest}</IsLatest><LastModified>${date}</LastModified>`
      return body === null
        ? `<DeleteMarker>${about}</DeleteMarker>`
        : `<Version>${about}<ETag>${escaped(etagOf(body))}</ETag></Version>`
    })
    return `<ListVersionsResult>${more}${items.join("")}</ListVersionsResult>`
  }

  const answer = (
    status: number,
    body: string | Uint8Array = "",
    headers: Record<string, string> = {}
  ) => ({
    response: {
      statusCode: status,
      headers: { "content-type": "application/xml", ...headers } as Record<
        string,
        string
      >,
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
    const source = request.headers["x-amz-copy-source"]
    if (request.method === "PUT" && source !== undefined) {
      const [path = "", id] = source.split("?versionId=")
      const wanted = decodeURIComponent(path)
      const found = versions.find(
        (one) => one.id === id && `${bucket}/${one.key}` === wanted
      )
      if (!found?.body) return failure(404, "NoSuchVersion")
      keep(key, found.body)
      return answer(
        200,
        `<CopyObjectResult><ETag>${escaped(etagOf(found.body))}</ETag></CopyObjectResult>`
      )
    }
    if (request.method === "PUT") {
      const body = await bytesOf(request.body)
      if (damages) body.writeUInt8(body.readUInt8(0) ^ 1, 0)
      const sum = createHash("sha256").update(body).digest("base64")
      if (request.headers["x-amz-checksum-sha256"] !== sum)
        return failure(400, "BadDigest")
      // Nothing may wait between here and the end: checking and writing are one step.
      const saved = files.get(key)
      const expected = request.headers["if-match"]
      if (expected !== undefined && !saved) return failure(404, "NoSuchKey")
      if (
        (expected !== undefined && saved && expected !== etagOf(saved)) ||
        (request.headers["if-none-match"] === "*" && saved)
      )
        return failure(412, "PreconditionFailed")
      keep(key, new Uint8Array(body))
      return answer(200, "", { etag: etagOf(body) })
    }
    if (request.method === "POST" && "delete" in query) {
      const xml = (await bytesOf(request.body)).toString()
      const errors: string[] = []
      for (const [, name = ""] of xml.matchAll(/<Key>([^<]*)<\/Key>/g))
        if (kept.has(name))
          errors.push(
            `<Error><Key>${escaped(name)}</Key><Code>AccessDenied</Code></Error>`
          )
        else keep(name, null)
      return answer(200, `<DeleteResult>${errors.join("")}</DeleteResult>`)
    }
    if (request.method === "GET" && "versions" in query)
      return answer(200, listVersions(query))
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
          .map(
            (name) =>
              `<Contents><Key>${escaped(name)}</Key><ETag>${escaped(etagOf(files.get(name) ?? new Uint8Array()))}</ETag></Contents>`
          )
          .join("")}</ListBucketResult>`
      )
    }
    const found = files.get(key)
    return found
      ? answer(200, found, { etag: etagOf(found) })
      : failure(404, "NoSuchKey")
  }

  const handleOrFail = async (
    request: Request,
    { abortSignal }: { abortSignal?: AbortSignal } = {}
  ): ReturnType<typeof handle> => {
    requests.push(
      `${request.method} ${request.path.split("/").slice(2).join("/")}`
    )
    const failing = failures.shift()
    if (failing === "request") throw broken()
    if (failing === "conflict")
      return failure(409, "ConditionalRequestConflict")
    if (failing === "hang")
      return new Promise((_, reject) =>
        abortSignal?.addEventListener("abort", () =>
          reject(
            Object.assign(new Error("Request aborted"), { name: "AbortError" })
          )
        )
      )
    const answered = await handle(request)
    if (failing === "answer") throw broken()
    if (failing === "body" || failing === "hanging body")
      answered.response.body = new Readable({
        read() {
          if (failing === "body") this.destroy(broken())
        },
      })
    return answered
  }

  const settings: S3ClientConfig = {
    forcePathStyle: true,
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
    requestHandler: { handle: handleOrFail } as never,
  }
  const client = new S3Client({ ...settings, region: REGION, maxAttempts: 1 })
  return { client, settings, files, kept, failures, requests }
}
