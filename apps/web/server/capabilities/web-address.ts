/**
 * Which addresses on the web the agent may open and link. The provider fetches the page, redirects
 * included, from its own servers: ours never connect to it, so nothing inside our network can
 * be reached. This keeps names and numbers of private machines from being asked for at all.
 */

/** Names that stand for a machine or a network of one's own (RFC 6761, 6762, 8375 and ICANN's "internal"). */
const PRIVATE_NAME =
  /(^|\.)(localhost|local|internal|intranet|private|lan|home|corp|home\.arpa|test|invalid|onion)$/

/** The address without its #, or null when it is not a page on the public web. */
export function publicAddress(typed: string): string | null {
  const url = URL.parse(typed.trim())
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:"))
    return null
  if (url.username || url.password || url.port) return null
  const host = url.hostname.replace(/\.$/, "")
  // A bare number is no public page. `URL` has already written 2130706433 and 0x7f.1 as 127.0.0.1.
  if (host.startsWith("[") || /^[\d.]+$/.test(host)) return null
  if (!host.includes(".") || PRIVATE_NAME.test(host)) return null
  url.hash = ""
  return url.href
}

/** Every public address in a text that a person wrote. */
export const addressesIn = (text: string): string[] =>
  (text.match(/https?:\/\/[^\s<>"'`]+/gi) ?? []).flatMap((found) => {
    const address = publicAddress(found.replace(/[.,;:!?)\]}]+$/, ""))
    return address ? [address] : []
  })
