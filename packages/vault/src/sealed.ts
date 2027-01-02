/**
 * The form of a locked key: a sealed box. Each is locked with a pair of X25519 keys made for it
 * alone and the public half of the lock. Only the private half of the lock opens it, so
 * whoever locks one cannot open it again.
 *
 * Whose key it is goes into the lock (`KeyPlace`). A box copied into the row of another tenant,
 * or to another connection of the same one, does not open.
 */
import {
  createHash,
  createPublicKey,
  diffieHellman,
  hkdfSync,
} from "node:crypto"
import type { KeyObject } from "node:crypto"

/** Where a key belongs, as in `trading_connections`. */
export interface KeyPlace {
  accountId: string
  /** The id of the connection. */
  id: string
  exchange: "kalshi" | "kalshi_demo"
}

/** What is inside. */
export interface KeyInside {
  keyId: string
  /** PKCS#8 as PEM, whatever form it came in. */
  privateKey: string
}

export const VERSION = "v1"
export const CIPHER = "aes-256-gcm"
export const IV_BYTES = 12
export const TAG_BYTES = 16

const LOCK_TYPE = "x25519"
export const isLockKey = (key: KeyObject): boolean =>
  key.asymmetricKeyType === LOCK_TYPE

const raw = (publicKey: KeyObject): Buffer =>
  publicKey.export({ type: "spki", format: "der" })

/** Names a lock without telling anything of its private half, so that it can be changed one day. */
export const lockIdOf = (key: KeyObject): string =>
  createHash("sha256")
    .update(raw(key.type === "private" ? createPublicKey(key) : key))
    .digest("base64url")
    .slice(0, 12)

/** What the box is bound to. JSON, so that no two places can read the same. */
export const boundTo = (
  { accountId, id, exchange }: KeyPlace,
  lockId: string
): Buffer =>
  Buffer.from(
    JSON.stringify([
      "ktrader kalshi key",
      VERSION,
      lockId,
      accountId,
      exchange,
      id,
    ])
  )

/** The key of the cipher, which both sides work out: each from its own private half and the other's public one. */
export const cipherKey = (
  { mine, theirs }: { mine: KeyObject; theirs: KeyObject },
  ephemeral: KeyObject,
  bound: Buffer
): Buffer =>
  Buffer.from(
    hkdfSync(
      "sha256",
      diffieHellman({ privateKey: mine, publicKey: theirs }),
      raw(ephemeral),
      bound,
      32
    )
  )
