/**
 * Whose address a request has that Vercel passes on to our own server. There the load
 * balancer only sees Vercel, and a visitor can write any header. So Vercel says the
 * address together with a secret that both know, `KTRADER_FORWARD_SECRET`, and an
 * address without the right one counts for nothing.
 *
 * Both sides are here: `withForwardedAddress` runs on Vercel, `forwardedAddress` on ours.
 * The secret proves one thing only. It lets nobody in and replaces no session.
 */
import { createHash, timingSafeEqual } from "node:crypto"
import { isIP } from "node:net"

export const FORWARD_SECRET_HEADER = "x-ktrader-forward-secret"
export const FORWARD_ADDRESS_HEADER = "x-ktrader-forward-address"

/** A shorter one could be guessed. It then counts as none. */
export const SHORTEST_FORWARD_SECRET = 32

type Settings = Readonly<Record<string, string | undefined>>

function secretOf(env: Settings): string | null {
  const secret = env.KTRADER_FORWARD_SECRET?.trim() ?? ""
  return secret.length >= SHORTEST_FORWARD_SECRET ? secret : null
}

const digest = (text: string): Buffer =>
  createHash("sha256").update(text).digest()

/**
 * The headers to pass a visitor's request on with. What the visitor sent under these two
 * names is always taken out, also when there is no secret.
 *
 * @param address The visitor's address as Vercel says it, in `x-real-ip`.
 */
export function withForwardedAddress(
  headers: Headers,
  address: string | null,
  env: Settings = process.env
): Headers {
  const passed = new Headers(headers)
  passed.delete(FORWARD_SECRET_HEADER)
  passed.delete(FORWARD_ADDRESS_HEADER)
  const secret = secretOf(env)
  if (secret === null || address === null) return passed
  passed.set(FORWARD_SECRET_HEADER, secret)
  passed.set(FORWARD_ADDRESS_HEADER, address)
  return passed
}

/** The visitor's address, when the request proves that Vercel says it. Null otherwise. */
export function forwardedAddress(
  headers: Headers,
  env: Settings = process.env
): string | null {
  const secret = secretOf(env)
  const sent = headers.get(FORWARD_SECRET_HEADER)
  if (secret === null || sent === null) return null
  // Hashed first, so that comparing takes the same time whatever was sent.
  if (!timingSafeEqual(digest(sent), digest(secret))) return null
  const address = headers.get(FORWARD_ADDRESS_HEADER)?.trim() ?? ""
  return isIP(address) === 0 ? null : address
}
