/**
 * Vercel's Blob service as far as `@vercel/blob` 3 uses it, in memory, so that the
 * tests go through the real library. Written after its source and the documented
 * behaviour: conditional writes, a cache that serves old versions, pages.
 */
import { createHash } from "node:crypto"

const STORE = "teststore"
export const TEST_TOKEN = `vercel_blob_rw_${STORE}_notarealtoken`
const PAGE = 3

export interface BlobService {
  /** Put this in the place of `globalThis.fetch`. */
  fetch: typeof fetch
  /** Requests so far, as "PUT name", "GET name", "LIST prefix" or "DELETE names". */
  requests: string[]
  /** What goes wrong with the next request: it never arrives, or its answer gets lost. */
  failNext(how: "request" | "answer"): void
}

export function createBlobService(): BlobService {
  const blobs = new Map<string, { body: Uint8Array; etag: string }>()
  const cached = new Map<string, { body: Uint8Array; etag: string }>()
  const requests: string[] = []
  let failure: "request" | "answer" | null = null

  async function answer(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (request.headers.get("authorization") !== `Bearer ${TEST_TOKEN}`)
      return refuse(403, "forbidden", "no access")

    if (url.host === `${STORE}.private.blob.vercel-storage.com`) {
      const name = decodeURIComponent(url.pathname.slice(1))
      requests.push(`GET ${name}`)
      const fresh = url.searchParams.get("cache") === "0"
      const found = (fresh ? null : cached.get(name)) ?? blobs.get(name)
      if (!found) return new Response("not found", { status: 404 })
      cached.set(name, found)
      // Compressed on the way, which makes the ETag a weak one.
      return new Response(new Uint8Array(found.body), {
        headers: { etag: `W/${found.etag}` },
      })
    }

    if (
      `${url.origin}${url.pathname}`.startsWith("https://vercel.com/api/blob")
    ) {
      const name = url.searchParams.get("pathname")
      if (request.method === "PUT" && name !== null) return put(request, name)
      if (request.method === "POST" && url.pathname.endsWith("/delete")) {
        const { urls } = (await request.json()) as { urls: string[] }
        requests.push(`DELETE ${urls.join()}`)
        for (const gone of urls) blobs.delete(gone)
        return Response.json({})
      }
      if (request.method === "GET") return list(url.searchParams)
    }
    throw new Error(
      `the test service does not know ${request.method} ${url.href}`
    )
  }

  async function put(request: Request, name: string): Promise<Response> {
    requests.push(`PUT ${name}`)
    if (request.headers.get("x-vercel-blob-access") !== "private")
      return refuse(400, "bad_request", "this store is private")
    const body = new Uint8Array(await request.arrayBuffer())
    // Nothing may wait between here and the end: checking and writing are one step.
    const saved = blobs.get(name)
    const expected = request.headers.get("x-if-match")
    if (expected !== null && expected !== saved?.etag)
      return refuse(412, "precondition_failed", "ETag mismatch")
    if (saved && request.headers.get("x-allow-overwrite") !== "1")
      return refuse(400, "bad_request", "This blob already exists")
    const etag = `"${createHash("md5").update(body).digest("hex")}"`
    blobs.set(name, { body, etag })
    return Response.json({ url: `https://blob/${name}`, pathname: name, etag })
  }

  function list(query: URLSearchParams): Response {
    const prefix = query.get("prefix") ?? ""
    requests.push(`LIST ${prefix}`)
    const after = query.get("cursor") ?? ""
    const rest = [...blobs.keys()]
      .filter((name) => name.startsWith(prefix) && name > after)
      .sort()
    const page = rest.slice(0, PAGE)
    return Response.json({
      blobs: page.map((name) => ({
        pathname: name,
        etag: blobs.get(name)?.etag,
        uploadedAt: new Date(0).toISOString(),
      })),
      hasMore: rest.length > PAGE,
      cursor: rest.length > PAGE ? page.at(-1) : undefined,
    })
  }

  return {
    requests,
    failNext(how) {
      failure = how
    },
    async fetch(input, init) {
      const failing = failure
      failure = null
      // What Node's fetch throws when a connection breaks.
      if (failing === "request") throw new TypeError("fetch failed")
      const response = await answer(new Request(input, init))
      if (failing === "answer") throw new TypeError("fetch failed")
      return response
    },
  }
}

const refuse = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status })
