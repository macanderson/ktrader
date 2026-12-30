/**
 * Locks the key of a model provider before it is stored. File storage alone does not open
 * it: that takes one of the secrets of this deployment too. Customers' Kalshi keys are
 * something else, and `packages/vault` has those.
 */
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto"

type Env = Readonly<Record<string, string | undefined>>

export interface SealedKey {
  sealed: string
  /** The name of the setting whose value opens it. */
  sealedWith: string
  savedTs: number
}

/** The first one that is set is used. `lock.ts` insists on the first in production. */
const SECRETS = ["OWNER_ACCESS_KEY", "STELLA_TOKEN"] as const

const lockFrom = (env: Env, name: string): Buffer | null => {
  const secret = SECRETS.some((known) => known === name) && env[name]?.trim()
  return secret
    ? Buffer.from(
        hkdfSync("sha256", secret, "", "ktrader: the agent's model key", 32)
      )
    : null
}

const CIPHER = "aes-256-gcm"
const IV_BYTES = 12
const TAG_BYTES = 16

/**
 * Null when this deployment has no secret to lock it with. `belongsTo` says whose key it is
 * and for which address: it opens for nothing else, also when somebody changes the document.
 */
export function sealKey(
  key: string,
  belongsTo: string,
  { env, now }: { env: Env; now: number }
): SealedKey | null {
  for (const sealedWith of SECRETS) {
    const lock = lockFrom(env, sealedWith)
    if (!lock) continue
    const iv = randomBytes(IV_BYTES)
    const cipher = createCipheriv(CIPHER, lock, iv)
    cipher.setAAD(Buffer.from(belongsTo))
    const locked = Buffer.concat([cipher.update(key, "utf8"), cipher.final()])
    return {
      sealed: Buffer.concat([iv, cipher.getAuthTag(), locked]).toString(
        "base64url"
      ),
      sealedWith,
      savedTs: now,
    }
  }
  return null
}

/** Null when it no longer opens. The key then has to be entered again. */
export function openKey(
  { sealed, sealedWith }: SealedKey,
  belongsTo: string,
  env: Env
): string | null {
  const lock = lockFrom(env, sealedWith)
  if (!lock) return null
  const all = Buffer.from(sealed, "base64url")
  try {
    const cipher = createDecipheriv(CIPHER, lock, all.subarray(0, IV_BYTES), {
      authTagLength: TAG_BYTES,
    })
    cipher.setAAD(Buffer.from(belongsTo))
    cipher.setAuthTag(all.subarray(IV_BYTES, IV_BYTES + TAG_BYTES))
    return Buffer.concat([
      cipher.update(all.subarray(IV_BYTES + TAG_BYTES)),
      cipher.final(),
    ]).toString("utf8")
  } catch {
    return null
  }
}
