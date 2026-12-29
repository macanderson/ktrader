/**
 * What a page does when the server says that the owner's session has ended:
 * it goes to the sign-in page, which leads back to it afterwards.
 */
import { SIGN_IN_PATH, signInPath } from "./gate"

/** What the server answers in place of data once the session has ended. */
const SIGNED_OUT_STATUS = 401

/** After this long on the way, a page that is still here was held back, and may try again. */
const GIVE_UP_MS = 30_000

/** The part of a window used here. */
export interface PageLike {
  readonly location: Pick<Location, "pathname" | "search" | "assign">
  addEventListener(
    type: "pagehide",
    listener: () => void,
    options: { once: true }
  ): void
}

/** Pages on their way to the sign-in page. */
const leaving = new WeakSet<PageLike>()

/**
 * Loads the sign-in page in place of this one. Does nothing on the sign-in page itself.
 *
 * When the session ends, everything that asks the server is refused at about the
 * same time. Only the first refusal counts: another start would cancel the
 * loading that is under way and begin it anew.
 */
export function leaveForSignIn(page: PageLike = window): void {
  const { pathname, search } = page.location
  if (pathname === SIGN_IN_PATH || leaving.has(page)) return
  leaving.add(page)
  // The browser may keep the page and show it again on the way back. It can then leave once more.
  page.addEventListener("pagehide", () => leaving.delete(page), { once: true })
  // Whoever stops the loading stays on the page, and no event tells of it.
  setTimeout(() => leaving.delete(page), GIVE_UP_MS)
  page.location.assign(signInPath(`${pathname}${search}`))
}

/**
 * Wraps a `fetch` for this app's own server. An answer that says the session
 * has ended also sends the page to sign in, so that it does not stay behind
 * with numbers that no longer change.
 */
export function watchSession(
  send: typeof fetch,
  page?: PageLike
): typeof fetch {
  return async (input, init) => {
    const response = await send(input, init)
    if (response.status === SIGNED_OUT_STATUS) leaveForSignIn(page)
    return response
  }
}

/** The browser's own `fetch`, watched like that. What the pages ask their server with. */
export const ownerFetch: typeof fetch = watchSession((input, init) =>
  fetch(input, init)
)
