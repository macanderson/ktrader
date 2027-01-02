/** Signing in, as the sign-in pages do it. Nothing here rejects. */
import {
  ASK_LINK_PATH,
  SESSION_PATH,
  USE_CODE_PATH,
  USE_LINK_PATH,
} from "./gate"

/** What the three addresses for signing in by mail answer when they take what was sent. */
export type LinkAnswer =
  /** The same for an address that nobody here has. */
  | { kind: "asked" }
  | { kind: "signed_in" }
  /** The link was pressed in another browser than the one that asked. That one takes this code. */
  | { kind: "code"; code: string }

export type Reply<T> =
  | { ok: true; value: T }
  /** `problem` says why not and what to do now. `reason` is for the page's code. */
  | { ok: false; problem: string; reason: string | null }

const NO_ANSWER =
  "The server did not answer. Check the connection, then try again."

/** Every secret travels in the body of one request and is kept nowhere in the browser. */
async function post<T>(
  path: string,
  body: object,
  send: typeof fetch
): Promise<Reply<T>> {
  let response: Response
  try {
    response = await send(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    })
  } catch {
    return { ok: false, problem: NO_ANSWER, reason: null }
  }
  const answer = (await response.json().catch(() => null)) as unknown
  if (response.ok) return { ok: true, value: answer as T }
  const field = (name: string): string | null => {
    const value =
      typeof answer === "object" && answer !== null && name in answer
        ? (answer as Readonly<Record<string, unknown>>)[name]
        : null
    return typeof value === "string" && value !== "" ? value : null
  }
  return {
    ok: false,
    reason: field("reason"),
    problem:
      field("error") ??
      `The server could not sign you in (${response.status}). Try again in a moment.`,
  }
}

/** @param send The browser's `fetch`, or a stand-in for it in a test. */
export const signIn = (
  key: string,
  send: typeof fetch
): Promise<Reply<unknown>> => post(SESSION_PATH, { key }, send)

export const askForLink = (
  email: string,
  send: typeof fetch
): Promise<Reply<LinkAnswer>> => post(ASK_LINK_PATH, { email }, send)

export const pressLink = (
  token: string,
  send: typeof fetch
): Promise<Reply<LinkAnswer>> => post(USE_LINK_PATH, { token }, send)

export const typeCode = (
  code: string,
  send: typeof fetch
): Promise<Reply<LinkAnswer>> => post(USE_CODE_PATH, { code }, send)

/** Whether this browser is signed in by now, such as by the link in another tab. */
export const isSignedInNow = (send: typeof fetch): Promise<boolean> =>
  send(SESSION_PATH, { cache: "no-store" }).then(
    ({ ok }) => ok,
    () => false
  )
