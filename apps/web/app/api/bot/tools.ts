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

import { senderOf } from "../../../lib/owner/sender"

import type { Refusal } from "../../bot/api"
import { SAMPLE_COOKIE, samplesAllowed } from "../../journal/sources"
import { requireOwnerPage } from "../../owner"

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

/**
 * The storage for the request at hand, for the owner only: anybody else is
 * sent to the sign-in page. Call `await connection()` first in a GET handler
 * or a page.
 */
export async function botTools(): Promise<BotTools> {
  await requireOwnerPage()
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

/**
 * The same for a request that changes something. A browser names the page a
 * POST comes from, and another site cannot leave that out or make it up, so a
 * command from another site is refused before anything is read. A request
 * without a name comes from no browser: a script or a terminal. Like every
 * request it only gets storage as the owner (`botTools`), which behind the
 * lock means that it carries the owner's session.
 */
export const answerCommand = <T>(
  request: Request,
  ask: (tools: BotTools) => Promise<Answer<T>>
): Promise<Response> =>
  senderOf(request.headers) === "other_site"
    ? Promise.resolve(refuse(403, OTHER_SITE))
    : answer(ask)
