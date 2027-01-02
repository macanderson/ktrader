/**
 * Locks a person's Kalshi key before it is stored. For the web app. What is here can only lock:
 * the private half of the lock is on the bot's server and never comes near this code.
 */
import {
  createCipheriv,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto"
import type { KeyObject } from "node:crypto"

import {
  boundTo,
  CIPHER,
  cipherKey,
  IV_BYTES,
  isLockKey,
  lockIdOf,
  VERSION,
} from "./sealed"
import type { KeyInside, KeyPlace } from "./sealed"

export type { KeyInside, KeyPlace } from "./sealed"

/** The setting with the public half. `docs/operations.md`, "The lock for saved Kalshi keys". */
export const LOCK_SETTING = "VAULT_PUBLIC_KEY"

/**
 * The lock of this server. Null when none is set, or when the setting holds anything but the
 * public half of an X25519 pair. The private half is refused although it holds the public one:
 * it has no business in the web app.
 */
export function readLock(
  env: Readonly<Record<string, string | undefined>>
): KeyObject | null {
  const given = env[LOCK_SETTING]?.trim() ?? ""
  if (given === "") return null
  const text = given.includes("-----BEGIN")
    ? given.replaceAll("\\n", "\n")
    : Buffer.from(given, "base64").toString("utf8")
  if (!text.includes("-----BEGIN PUBLIC KEY-----")) return null
  try {
    const key = createPublicKey(text)
    return isLockKey(key) ? key : null
  } catch {
    return null
  }
}

/** Locks a key for one place. The text holds nothing that says what the key is. */
export function lockKey(
  lock: KeyObject,
  place: KeyPlace,
  key: { keyId: string; privateKey: KeyObject }
): string {
  const inside: KeyInside = {
    keyId: key.keyId,
    privateKey: key.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString(),
  }
  const once = generateKeyPairSync("x25519")
  const lockId = lockIdOf(lock)
  const bound = boundTo(place, lockId)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(
    CIPHER,
    cipherKey({ mine: once.privateKey, theirs: lock }, once.publicKey, bound),
    iv
  )
  cipher.setAAD(bound)
  const locked = Buffer.concat([
    cipher.update(JSON.stringify(inside), "utf8"),
    cipher.final(),
  ])
  return [
    VERSION,
    lockId,
    ...[
      once.publicKey.export({ type: "spki", format: "der" }),
      iv,
      cipher.getAuthTag(),
      locked,
    ].map((part) => part.toString("base64url")),
  ].join(".")
}
