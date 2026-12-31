/**
 * How long this server lives, on Vercel and on a server of our own: until when a request
 * may take, what goes on after its answer, and what happens when the server is stopped.
 * The only file of the web app that may ask `@vercel/functions`: `running.test.ts`.
 *
 * | | A function on Vercel | `next start` on our server |
 * |---|---|---|
 * | `getDeadline` | when Vercel cuts it off | undefined: nothing cuts it off |
 * | `waitUntil` | keeps the function alive | `after()`: SIGTERM waits for the work |
 * | `stopping` | never aborts | aborts on SIGTERM |
 */
import {
  getDeadline as deadlineOnVercel,
  waitUntil as waitOnVercel,
} from "@vercel/functions"
import { after } from "next/server"

import { VERCEL_SIGNS } from "../lib/owner/lock"

import { logError } from "./log"

const isOnVercel = (): boolean =>
  VERCEL_SIGNS.some((name) => Boolean(process.env[name]?.trim()))

/** When the platform cuts this request off. Undefined where nothing does. */
export const getDeadline = (): Date | undefined =>
  isOnVercel() ? deadlineOnVercel() : undefined

/**
 * Keeps the server for `work` that goes on after the answer. On our server an error of it
 * goes into the log here, because nobody waits for it any more.
 */
export function waitUntil(work: Promise<unknown>): void {
  if (isOnVercel()) return waitOnVercel(work)
  const handled = work.catch((error: unknown) =>
    logError("doing what goes on after the answer", error)
  )
  try {
    after(handled)
  } catch {
    // Not inside a request of Next's, as in a unit test. The work goes on all the same.
  }
}

/**
 * Aborts when our server is told to stop. Next.js then takes no new request and waits for
 * those that run, so whatever could go on for minutes ends by itself here.
 */
export function stopping(): AbortSignal {
  // On `globalThis`, because each route can load its own copy of this module.
  const shared = globalThis as { ktraderStopping?: AbortSignal }
  if (shared.ktraderStopping) return shared.ktraderStopping
  const controller = new AbortController()
  // Next.js has its own listener and ends the process. This one only spreads the word.
  if (!isOnVercel()) process.once("SIGTERM", () => controller.abort())
  return (shared.ktraderStopping = controller.signal)
}

/** For a stream: ends when its reader has gone, and when the server stops. */
export const whileRead = (request: Request): AbortSignal =>
  isOnVercel() ? request.signal : AbortSignal.any([request.signal, stopping()])

/**
 * For work that has to finish although whoever started it has stopped waiting. On Vercel
 * the request itself never aborts for such a route (`supportsCancellation` in
 * vercel.json). Under `next start` it does as soon as the caller hangs up.
 */
export const whileRunning = (request: Request): AbortSignal =>
  isOnVercel() ? request.signal : stopping()
