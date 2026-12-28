/**
 * Where a request that changes something comes from. A browser names the page
 * a POST comes from, and another site cannot leave that out or make it up.
 */
export type Sender =
  /** One of this app's own pages. */
  | "this_site"
  /** A page of another site, or one that hides where it is. */
  | "other_site"
  /** No browser: neither header is there. A script or a terminal. */
  | "no_browser"

export function senderOf(headers: Headers): Sender {
  const site = headers.get("sec-fetch-site")
  if (site !== null)
    return site === "same-origin" || site === "none"
      ? "this_site"
      : "other_site"
  const origin = headers.get("origin")
  if (origin === null) return "no_browser"
  const host = headers.get("x-forwarded-host") ?? headers.get("host")
  try {
    return new URL(origin).host === host ? "this_site" : "other_site"
  } catch {
    return "other_site"
  }
}
