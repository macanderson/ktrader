/**
 * What the routes of the Backtest page have in common: the storage of this
 * deployment, who is asking, and how an answer goes out. The decisions are in
 * `lib/backtest/server/service.ts`.
 */
import { randomUUID } from "node:crypto"

import type { Refusal } from "@/lib/backtest/api"
import type { Answer, BacktestTools } from "@/lib/backtest/server/service"

import { senderOf } from "../../../lib/owner/sender"
import { inRequest, logError, whereOf } from "../../../server/log"

import { storageOf } from "../../../server/storage"
import { requireUserPage } from "../../owner"

const HEADERS = { "Cache-Control": "no-store" }

const NO_ANSWER: Refusal = {
  reason: "unreachable",
  error: "The storage did not answer. Try again in a moment.",
}

const OTHER_SITE: Refusal = {
  reason: "other_site",
  error: "Backtests can only be started and saved on ktrader's own pages.",
}

/** The answer for a page of another site, which may change nothing here. Null for anybody else. */
export const refuseOtherSite = ({ headers }: Request): Response | null =>
  senderOf(headers) === "other_site"
    ? Response.json(OTHER_SITE, { status: 403, headers: HEADERS })
    : null

/** The storage for the request at hand, for whoever is signed in: anybody else is sent to the sign-in page. */
export async function backtestTools(): Promise<BacktestTools> {
  const { viewer, store, openDb } = storageOf(await requireUserPage())
  return {
    store,
    database: openDb,
    viewer,
    caller: "person",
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
 * Asks the service and sends its answer. Storage that breaks in the middle is an
 * answer too: what it said goes into the log only, because it can name what is
 * secret.
 */
export async function answer<T>(
  request: Request,
  ask: (tools: BacktestTools) => Promise<Answer<T>>,
  send: (value: T) => Response = (value) =>
    Response.json(value, { headers: HEADERS })
): Promise<Response> {
  const where = whereOf(request)
  try {
    const found = await inRequest(where, async () => ask(await backtestTools()))
    return found.ok
      ? send(found.value)
      : Response.json(found.refusal, { status: found.status, headers: HEADERS })
  } catch (error) {
    logError("answering", error, where)
    return Response.json(NO_ANSWER, { status: 503, headers: HEADERS })
  }
}
