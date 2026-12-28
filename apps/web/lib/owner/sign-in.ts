/** Signing in, as the sign-in page does it. Nothing here rejects. */
import { SESSION_PATH } from "./gate"

export type SignInReply =
  | { ok: true }
  /** Not signed in. `problem` says why and what to do now. */
  | { ok: false; problem: string }

const NO_ANSWER =
  "The server did not answer. Check the connection, then try again."

/**
 * Sends the access key. It travels in the body of one request and is kept
 * nowhere in the browser.
 *
 * @param send The browser's `fetch`, or a stand-in for it in a test.
 */
export async function signIn(
  key: string,
  send: typeof fetch
): Promise<SignInReply> {
  let response: Response
  try {
    response = await send(SESSION_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key }),
      cache: "no-store",
    })
  } catch {
    return { ok: false, problem: NO_ANSWER }
  }
  if (response.ok) return { ok: true }
  const answer = (await response.json().catch(() => null)) as unknown
  const said =
    typeof answer === "object" && answer !== null && "error" in answer
      ? answer.error
      : null
  return {
    ok: false,
    problem:
      typeof said === "string" && said !== ""
        ? said
        : `The server could not sign you in (${response.status}). Try again in a moment.`,
  }
}
