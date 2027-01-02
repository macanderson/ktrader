/**
 * How every address under /api answers. A route says who may ask, and this
 * checks it, in this order, before the route's own code runs:
 *
 * 1. The person: 401 for a stranger.
 * 2. The sender, for a change: 403 for a page of another site.
 * 3. The feature: 403 when the account does not include it.
 * 4. The size of what was sent: 413, before any of it is parsed.
 * 5. Its shape: 400.
 * 6. How often: 429.
 *
 * What the route then answers, or a store that breaks on the way, goes out from
 * here too. `api/owner-check.test.ts` fails when a route does without this.
 */
import type { Viewer } from "@ktrader/db"
import type { Check } from "@ktrader/db/check"
import { connection } from "next/server"

import { type Access, requireSession, signedOut, viewerOf } from "../app/owner"
import { senderOf } from "../lib/owner/sender"
import type { ProgramDoor } from "../lib/owner/session"

import { mayUse } from "./capabilities/access"
import { networkAddressOf } from "./limits"
import type { Limiter } from "./limits"
import { inRequest, logError, logRefusal, whereOf } from "./log"

const HEADERS = { "Cache-Control": "no-store" }

/** The most that a request may send. A command or a setting is far smaller. */
export const MOST_BYTES = 16_384

/** The same at the doors for capabilities: a plan of the search, a report or an issue is long. Each input has its own limit too. */
export const MOST_CAPABILITY_BYTES = 600_000

export interface Refusal {
  /** One word for the page's code. */
  reason: string
  /** A whole sentence for the person. */
  error: string
}

/** What a route's own code decides: a value, or a refusal in plain words. */
export type Answer<T> =
  { ok: true; value: T } | { ok: false; status: number; refusal: Refusal }

/** A whole `Response` is only for what is not plain JSON, such as one that sets a cookie. */
type Reply = Response | Answer<unknown>

export const refuse = (
  status: number,
  refusal: Refusal,
  headers: Record<string, string> = {}
): Response =>
  Response.json(refusal, { status, headers: { ...HEADERS, ...headers } })

const OTHER_SITE: Refusal = {
  reason: "other_site",
  error: "This has to come from one of ktrader's own pages.",
}
const NOT_ALLOWED: Refusal = {
  reason: "not_allowed",
  error: "This account does not include this part of ktrader.",
}
const TOO_LARGE: Refusal = {
  reason: "too_large",
  error: "That is more than the server takes at once.",
}
const BAD_REQUEST: Refusal = {
  reason: "bad_request",
  error:
    "The server could not read this request. Load the page again, then try once more.",
}
export const NO_ANSWER: Refusal = {
  reason: "unreachable",
  error: "The storage did not answer. Try again in a moment.",
}

const TOO_MANY = "too_many"

/** The answer to somebody who tried too often. */
export function tooMany(waitMs: number): Response {
  const seconds = Math.ceil(waitMs / 1_000)
  return refuse(
    429,
    {
      reason: TOO_MANY,
      error: `That was too often. Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`,
    },
    { "Retry-After": String(seconds) }
  )
}

/** Any JSON object. For a route whose own code says what is wrong with the fields. */
export const isObject: Check<Readonly<Record<string, unknown>>> = (
  value
): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export interface Checks<B> {
  /** What the person's account has to include. Every route has to say. */
  feature: Access
  /** Whether the request changes something. Then it has a body, and its sender counts. */
  changes?: boolean
  /** Where the owner's own programs may ask too, with a token for this door in place of a session. */
  programs?: ProgramDoor
  /** Whether the widgets may ask too, with a token that opens nothing else. Only for a route that reads. */
  widgets?: boolean
  /** Whether a monitor may ask too, with the secret of the scheduled jobs. Only for a route that reads. */
  monitors?: boolean
  /** The most that this route takes. `MOST_BYTES` unless it needs more. */
  mostBytes?: number
  /** The shape of the body. Without it the route gets whatever was sent. */
  body?: Check<B>
  /** How often one account, and one address, may ask. */
  limit?: {
    by: Limiter
    /** What is never held up. */
    spares?(body: B): boolean
  }
  /**
   * Hears of a request of a known account that is stopped here, before the route's own code:
   * too large, of the wrong shape or too often. For a route that writes down every use.
   */
  onStop?(stopped: Stopped): void
}

export interface Stopped {
  /** The word of the refusal. */
  reason: string
  request: Request
  viewer: Viewer
  params: Readonly<Record<string, string>>
  /** What was sent. Null when that is what was wrong. */
  body: unknown
}

/** What a route's own code gets. */
export interface Asked<B> {
  request: Request
  /** The part of the address behind the question mark. */
  query: URLSearchParams
  /** The parts of the address in brackets, by name. */
  params: Readonly<Record<string, string>>
  /** Null for a request that changes nothing, and for what is no JSON. */
  body: B
}

export interface AskedBy<B> extends Asked<B> {
  viewer: Viewer
}

/** What Next.js calls. It always passes both. */
export type RouteHandler = (
  request?: Request,
  context?: { params: Promise<unknown> }
) => Promise<Response>

/** What was sent, as text. Null as soon as it is more than `most` bytes. */
async function textOf(request: Request, most: number): Promise<string | null> {
  if (Number(request.headers.get("content-length")) > most) return null
  const reader = request.body?.getReader()
  if (!reader) return ""
  const decoder = new TextDecoder()
  let text = ""
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    // The length is only what the sender claims. This is what arrived.
    if (size > most) {
      void reader.cancel().catch(() => undefined)
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
}

/** The body as the route wants it, or the answer that says why not. */
async function bodyOf<B>(
  request: Request,
  {
    changes,
    body,
    mostBytes = MOST_BYTES,
  }: Pick<Checks<B>, "changes" | "body" | "mostBytes">
): Promise<{ body: B } | { status: number; refusal: Refusal }> {
  let sent: unknown = null
  if (changes) {
    const text = await textOf(request, mostBytes).catch(() => "")
    if (text === null) return { status: 413, refusal: TOO_LARGE }
    try {
      sent = JSON.parse(text)
    } catch {
      // No JSON. The shape decides whether that is a problem.
    }
    if (body && !body(sent)) return { status: 400, refusal: BAD_REQUEST }
  }
  return { body: sent as B }
}

async function send(
  request: Request,
  work: () => Promise<Reply> | Reply
): Promise<Response> {
  const where = whereOf(request)
  try {
    const reply = await inRequest(where, work)
    if (reply instanceof Response) {
      // Whatever passes the answer on would otherwise decide by itself whether to keep it.
      if (!reply.headers.has("Cache-Control"))
        reply.headers.set("Cache-Control", HEADERS["Cache-Control"])
      return reply
    }
    return reply.ok
      ? Response.json(reply.value, { headers: HEADERS })
      : refuse(reply.status, reply.refusal)
  } catch (error) {
    // What a store said goes into the log only, because it can name what is secret.
    logError("answering", error, where)
    return refuse(503, NO_ANSWER)
  }
}

const paramsOf = async (
  context: Parameters<RouteHandler>[1]
): Promise<Readonly<Record<string, string>>> =>
  ((await context?.params) ?? {}) as Record<string, string>

/** What the log and the limits call the tenant. It decides nothing. */
export const accountOf = ({ accountId, userId }: Viewer): string =>
  accountId ?? userId

/** Stands in for a request that a test leaves out. */
const NO_REQUEST = "https://ktrader.invalid"

/** A route for somebody who is signed in and whose account includes `feature`. */
export function route<B = unknown>(
  checks: Checks<B>,
  handler: (asked: AskedBy<B>) => Promise<Reply> | Reply
): RouteHandler {
  return async (request = new Request(NO_REQUEST), context) => {
    // Without this the build would answer once, for everybody.
    if (!checks.changes) await connection()
    const session = await requireSession({
      programs: checks.programs,
      widgets: checks.widgets && !checks.changes,
      monitors: checks.monitors && !checks.changes,
    })
    if (session instanceof Response) return session
    if (checks.changes && senderOf(request.headers) === "other_site")
      return refuse(403, OTHER_SITE)
    return send(request, async () => {
      const viewer = await viewerOf(session)
      if (!viewer) return signedOut()
      if (!mayUse(viewer, checks.feature)) {
        if (checks.changes) logRefusal(NOT_ALLOWED.reason, accountOf(viewer))
        return refuse(403, NOT_ALLOWED)
      }
      const params = await paramsOf(context)
      const stop = (reason: string, sent: unknown) =>
        checks.onStop?.({ reason, request, viewer, params, body: sent })
      const read = await bodyOf(request, checks)
      if ("refusal" in read) {
        stop(read.refusal.reason, null)
        return refuse(read.status, read.refusal)
      }
      const { body } = read
      const { limit } = checks
      if (limit && !limit.spares?.(body)) {
        const names = [
          `account:${accountOf(viewer)}`,
          `address:${networkAddressOf(request.headers)}`,
        ]
        for (const taken of await Promise.all(
          names.map((name) => limit.by.take(name))
        ))
          if (!taken.ok) {
            stop(TOO_MANY, body)
            return tooMany(taken.waitMs)
          }
      }
      return handler({
        request,
        viewer,
        body,
        query: new URL(request.url).searchParams,
        params,
      })
    })
  }
}

/**
 * A route that anybody may ask to change something: signing in and out. It asks
 * nobody who they are, so `api/owner-check.test.ts` keeps a list of these.
 */
export function openRoute(
  handler: (asked: Asked<unknown>) => Promise<Reply> | Reply
): RouteHandler {
  return async (request = new Request(NO_REQUEST), context) => {
    if (senderOf(request.headers) === "other_site")
      return refuse(403, OTHER_SITE)
    return send(request, async () => {
      const read = await bodyOf<unknown>(request, { changes: true })
      if ("refusal" in read) return refuse(read.status, read.refusal)
      return handler({
        request,
        body: read.body,
        query: new URL(request.url).searchParams,
        params: await paramsOf(context),
      })
    })
  }
}
