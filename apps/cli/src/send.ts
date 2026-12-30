/**
 * How the command line reaches the web app. Not with `fetch`: that gives up after 300 seconds
 * without an answer and has no setting for it, and a command may take as long as a function of
 * the web app runs, 800 seconds (`maxDuration` in `apps/web/app/api/capabilities`).
 * `NODE_USE_ENV_PROXY`, which `bin/ktrader.mjs` sets, holds for `node:https` as for `fetch`.
 */
import { request as overHttp } from "node:http"
import { request as overHttps } from "node:https"

/** Longer than any function runs. Whatever has not answered by then never will. */
const LONGEST_MS = 900_000

export interface Sent {
  method: "GET" | "POST"
  headers: Record<string, string>
  body?: string
}

/**
 * Rejects with `BrokeOff` when the request had gone out, and with any other error when it had
 * not. A redirect is an answer like any other. Followed, it could carry the token elsewhere.
 */
export type Send = (url: URL, sent: Sent) => Promise<Response>

/** The request went out and no whole answer came back, so nobody here knows what came of it. */
export class BrokeOff extends Error {}

/** @param longestMs How long to wait for the whole answer. */
export const send = (
  url: URL,
  { method, headers, body }: Sent,
  longestMs = LONGEST_MS
): Promise<Response> =>
  new Promise((resolve, reject) => {
    const isPlain = url.protocol === "http:"
    let isOut = false
    const end = (cause: Error): void =>
      reject(isOut ? new BrokeOff("No answer came.", { cause }) : cause)
    const request = (isPlain ? overHttp : overHttps)(
      url,
      { method, headers, signal: AbortSignal.timeout(longestMs) },
      (answer) => {
        const parts: Uint8Array[] = []
        answer.on("data", (part: Uint8Array) => parts.push(part))
        answer.on("error", end)
        answer.on("end", () =>
          resolve(
            // An answer such as 204 may have no body, not even an empty one.
            new Response(parts.length > 0 ? Buffer.concat(parts) : null, {
              status: answer.statusCode,
            })
          )
        )
      }
    )
    request.on("finish", () => (isOut = true))
    request.on("error", end)
    request.end(body)
  })
