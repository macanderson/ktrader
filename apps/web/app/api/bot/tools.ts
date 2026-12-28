/**
 * What the routes of the Bot page have in common: the storage of this
 * deployment, who is asking, and how an answer goes out. The decisions are in
 * `service.ts`.
 *
 * A browser test can ask for made-up documents by name in a cookie, the way
 * the Journal's tests do. They are only ever read on a server that was started
 * with `KTRADER_SAMPLE_RECORDS=1`, never on Vercel.
 */
import { randomUUID } from "node:crypto"

import { getDb, getDocuments, getViewer } from "@ktrader/db"
import { cookies } from "next/headers"

import type { Refusal } from "../../bot/api"
import { SAMPLE_COOKIE, samplesAllowed } from "../../journal/sources"

import type { Answer, BotTools } from "./service"

const HEADERS = { "Cache-Control": "no-store" }

const NO_ANSWER: Refusal = {
  reason: "unreachable",
  error: "File storage did not answer. Try again in a moment.",
}

const OTHER_SITE: Refusal = {
  reason: "other_site",
  error: "A command for the bot has to come from this page.",
}

/** The names of the bot's stand-ins all begin like this. Other names belong to other pages' tests. */
const SAMPLE_PREFIX = "bot-"

/** The storage for the request at hand. Call `await connection()` first in a GET handler or a page. */
export async function botTools(): Promise<BotTools> {
  const sample = samplesAllowed()
    ? ((await cookies()).get(SAMPLE_COOKIE)?.value ?? null)
    : null
  if (sample?.startsWith(SAMPLE_PREFIX)) {
    // Loaded here and nowhere else, so that an ordinary server never runs any of it.
    const { sampleBotTools } = await import("../../../e2e/bot-samples")
    return sampleBotTools(sample)
  }
  return {
    sample: null,
    viewer: await getViewer(),
    store: getDocuments(),
    openDb: getDb,
    now: () => Date.now(),
    newId: randomUUID,
  }
}

/** What the page sent, or null when that is not JSON. */
export async function bodyOf(request: Request): Promise<unknown> {
  try {
    return (await request.json()) as unknown
  } catch {
    return null
  }
}

/**
 * Whether a request that changes something comes from this app's own pages.
 * A browser names the page a POST comes from, and another site cannot leave
 * that out or make it up. A request without a name comes from no browser.
 */
export function isFromThisSite(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site")
  if (site !== null) return site === "same-origin" || site === "none"
  const origin = request.headers.get("origin")
  if (origin === null) return true
  const host =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host")
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

const refuse = (status: number, refusal: Refusal): Response =>
  Response.json(refusal, { status, headers: HEADERS })

/**
 * Asks the service and sends its answer. Storage that breaks in the middle is an
 * answer too: what it said stays here, because it can name what is secret.
 */
export async function answer<T>(
  ask: (tools: BotTools) => Promise<Answer<T>>
): Promise<Response> {
  try {
    const found = await ask(await botTools())
    return found.ok
      ? Response.json(found.value, { headers: HEADERS })
      : refuse(found.status, found.refusal)
  } catch {
    return refuse(503, NO_ANSWER)
  }
}

/** The same for a request that changes something: it has to come from this app's own pages. */
export const answerCommand = <T>(
  request: Request,
  ask: (tools: BotTools) => Promise<Answer<T>>
): Promise<Response> =>
  isFromThisSite(request)
    ? answer(ask)
    : Promise.resolve(refuse(403, OTHER_SITE))
