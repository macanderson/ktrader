/**
 * Sessions: a cookie that says until when it is good, signed with a key that only this
 * deployment can work out. `v1` is the owner's. `v2` is a member's and names the tenant and the
 * user, so neither can be exchanged without breaking the signature.
 *
 * No session is stored on the server. The signing key is derived from the access
 * key, so a new access key ends every session at once. "Sign out everywhere" keeps one moment
 * for each user: a session that began before it is over (`sinceTs`). Hashing and signing use
 * Web Crypto, which the proxy and the route handlers both have. Time is an
 * argument.
 */
import { timingSafeEqual } from "node:crypto"

import { OWNER_ACCOUNT } from "@ktrader/db/schema-base"

/** The cookie that carries the session. */
export const SESSION_COOKIE = "ktrader-owner"

/** How long a session lasts. Then the owner signs in again. */
export const SESSION_MS = 30 * 24 * 60 * 60 * 1_000

const VERSION = "v1"
/** Ties the signing key to this one use of the access key. */
const LABEL = "ktrader owner session v1"
const MEMBER_VERSION = "v2"
/** Another key than the owner's, so that no session of a member can ever pass as one of theirs. */
const MEMBER_LABEL = "ktrader member session v2"
/** The id of a tenant or a user. Without a point, which parts a cookie. */
const ID = /^[A-Za-z0-9_-]{1,64}$/
/** An owner's session is about ninety characters and a member's up to 230. Nothing much longer is even looked at. */
const LONGEST_COOKIE = 250
/** Epoch milliseconds, written without a sign, a point or a leading zero. */
const EXPIRY = /^[1-9]\d{0,15}$/

const encoder = new TextEncoder()

const hex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("")

const hmacKey = (secret: BufferSource): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    "raw",
    secret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  )

const hmac = async (secret: BufferSource, text: string): Promise<ArrayBuffer> =>
  crypto.subtle.sign("HMAC", await hmacKey(secret), encoder.encode(text))

/**
 * Whether two texts are the same. Both are hashed first, so the comparison
 * takes the same time whatever was sent, and says nothing about the length.
 */
export async function sameText(one: string, other: string): Promise<boolean> {
  const [first, second] = await Promise.all(
    [one, other].map((text) =>
      crypto.subtle.digest("SHA-256", encoder.encode(text))
    )
  )
  if (!first || !second) return false
  return timingSafeEqual(new Uint8Array(first), new Uint8Array(second))
}

/**
 * The value of the session cookie: `v1.<expiry>.<signature>`. The signature is
 * an HMAC-SHA256 over `v1.<expiry>`, with a key made from the access key.
 *
 * @param expiresAt Epoch ms. The session is good until just before it.
 */
export async function makeSession(
  accessKey: string,
  expiresAt: number
): Promise<string> {
  const signed = `${VERSION}.${Math.trunc(expiresAt)}`
  const signingKey = await hmac(encoder.encode(accessKey), LABEL)
  return `${signed}.${hex(await hmac(signingKey, signed))}`
}

/**
 * Whether a cookie is a session of the owner that this access key signed and that has not
 * run out. What decides is the comparison with the cookie this deployment
 * would have made itself for the same expiry.
 */
export async function verifySession(
  accessKey: string,
  cookie: string | null | undefined,
  now: number
): Promise<boolean> {
  // No key signs nothing. The callers only come here with a real one.
  if (accessKey === "") return false
  if (!cookie || cookie.length > LONGEST_COOKIE) return false
  const [version, expiry, signature, ...more] = cookie.split(".")
  if (version !== VERSION || !expiry || !signature || more.length > 0)
    return false
  if (!EXPIRY.test(expiry)) return false
  const expiresAt = Number(expiry)
  const isSigned = await sameText(
    cookie,
    await makeSession(accessKey, expiresAt)
  )
  const isFresh = now < expiresAt
  return isSigned && isFresh
}

/** Whom a session names. */
export type Session =
  | {
      who: "owner"
      /** When it began, epoch ms. Not there without a cookie: no lock, or a token of a program. */
      sinceTs?: number
    }
  | { who: "member"; accountId: string; userId: string; sinceTs: number }

/**
 * The value of the cookie of a member: `v2.<tenant>.<user>.<expiry>.<signature>`. Whoever calls
 * this has made sure who it is. Throws for the owner's tenant, whose session is `makeSession`.
 *
 * @param expiresAt Epoch ms. The session is good until just before it.
 */
export async function makeMemberSession(
  accessKey: string,
  { accountId, userId }: { accountId: string; userId: string },
  expiresAt: number
): Promise<string> {
  if (!ID.test(accountId) || !ID.test(userId))
    throw new Error("That is no id of a tenant or a user.")
  if (accountId === OWNER_ACCOUNT || userId === OWNER_ACCOUNT)
    throw new Error("A member never works for the owner's tenant.")
  const signed = [
    MEMBER_VERSION,
    accountId,
    userId,
    Math.trunc(expiresAt),
  ].join(".")
  const signingKey = await hmac(encoder.encode(accessKey), MEMBER_LABEL)
  return `${signed}.${hex(await hmac(signingKey, signed))}`
}

/**
 * Whom a cookie names, when this access key signed it and it has not run out. Whether that
 * member still has an account is for `memberOfSession` in `@ktrader/db` to say.
 */
export async function readSession(
  accessKey: string,
  cookie: string | null | undefined,
  now: number
): Promise<Session | null> {
  if (await verifySession(accessKey, cookie, now))
    return { who: "owner", sinceTs: Number(cookie?.split(".")[1]) - SESSION_MS }
  if (accessKey === "" || !cookie || cookie.length > LONGEST_COOKIE) return null
  const [version, accountId = "", userId = "", expiry = "", , ...more] =
    cookie.split(".")
  if (version !== MEMBER_VERSION || more.length > 0) return null
  if (!ID.test(accountId) || !ID.test(userId) || !EXPIRY.test(expiry))
    return null
  if (accountId === OWNER_ACCOUNT || userId === OWNER_ACCOUNT) return null
  const expiresAt = Number(expiry)
  const isSigned = await sameText(
    cookie,
    await makeMemberSession(accessKey, { accountId, userId }, expiresAt)
  )
  return isSigned && now < expiresAt
    ? { who: "member", accountId, userId, sinceTs: expiresAt - SESSION_MS }
    : null
}

/** Whether what somebody typed is the access key. */
export const isAccessKey = (
  typed: string,
  accessKey: string
): Promise<boolean> => sameText(typed.trim(), accessKey)

/**
 * The `Set-Cookie` line for a session. Scripts cannot read the cookie, another
 * site's requests do not carry it, and it is only sent over https, except to a
 * developer's own machine.
 *
 * @param value What `makeSession` made. Empty to end the session.
 */
export function sessionCookie(value: string, secure: boolean): string {
  const lifetime = value === "" ? 0 : Math.floor(SESSION_MS / 1_000)
  return [
    `${SESSION_COOKIE}=${value}`,
    "Path=/",
    `Max-Age=${lifetime}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ")
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])

/** How a request came in from outside, also behind a load balancer. */
function wayOf(request: Request): { protocol: string; isLocal: boolean } {
  const url = new URL(request.url)
  const forwarded = request.headers.get("x-forwarded-proto")
  const protocol =
    forwarded?.split(",")[0]?.trim().toLowerCase() ??
    url.protocol.replace(":", "")
  const host =
    request.headers.get("x-forwarded-host") ??
    request.headers.get("host") ??
    url.host
  const name = host.trim().toLowerCase().replace(/:\d+$/, "")
  const isLocal = LOCAL_HOSTS.has(name) || name.endsWith(".localhost")
  return { protocol, isLocal }
}

/**
 * Whether the cookie of this request has to be marked `Secure`. Always, except
 * for plain http to a developer's own machine, where such a cookie would never
 * come back.
 */
export function needsSecureCookie(request: Request): boolean {
  const { protocol, isLocal } = wayOf(request)
  return !(protocol === "http" && isLocal)
}

/** Whether others on the way could read what was sent: plain http from another machine. */
export function comesInTheOpen(request: Request): boolean {
  const { protocol, isLocal } = wayOf(request)
  return protocol === "http" && !isLocal
}

/** Whether a request carries the secret of the scheduled jobs, the way Vercel sends it. */
export async function carriesJobSecret(
  authorization: string | null,
  settings: Readonly<Record<string, string | undefined>>
): Promise<boolean> {
  const secret = settings.CRON_SECRET?.trim()
  if (!secret) return false
  return sameText(authorization ?? "", `Bearer ${secret}`)
}

/** A shorter one could be guessed. It then counts as none. */
export const SHORTEST_TOKEN = 32

const carries = async (
  token: string | undefined,
  authorization: string | null
): Promise<boolean> => {
  const known = token?.trim() ?? ""
  return (
    known.length >= SHORTEST_TOKEN &&
    (await sameText(authorization ?? "", `Bearer ${known}`))
  )
}

/** Where the owner's own programs come in: MCP, or the capabilities by HTTP. */
export type ProgramDoor = "mcp" | "http"

/**
 * Whether a request carries a token that opens this door. `AGENT_ACCESS_TOKEN` opens both,
 * and nothing else. `KTRADER_MCP_TOKEN` opens MCP alone, so an MCP client can have one that
 * is replaced without touching the CLI.
 */
export async function carriesAgentToken(
  authorization: string | null,
  settings: Readonly<Record<string, string | undefined>>,
  door: ProgramDoor
): Promise<boolean> {
  return (
    (await carries(settings.AGENT_ACCESS_TOKEN, authorization)) ||
    (door === "mcp" &&
      (await carries(settings.KTRADER_MCP_TOKEN, authorization)))
  )
}

/**
 * Whether a request carries the token of the widgets on the owner's phone and Mac. It opens
 * the summary of the bots and nothing else, so a lost phone can change nothing.
 */
export async function carriesWidgetToken(
  authorization: string | null,
  settings: Readonly<Record<string, string | undefined>>
): Promise<boolean> {
  return carries(settings.KTRADER_WIDGET_TOKEN, authorization)
}
