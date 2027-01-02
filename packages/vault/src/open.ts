/**
 * Opens a person's Kalshi key. Only `apps/bot` may import this, and lint says so.
 *
 * Nothing calls it yet: one process runs the bots of the owner's tenant with the key of its
 * environment, and no bot of another tenant runs. The step that lets one trade reads the row
 * with `readEncryptedKey` of `@ktrader/db/connections`, which is on record each time, and opens
 * it here with `VAULT_PRIVATE_KEY`. It takes the key of the bot's own tenant and no other, and
 * has no key to fall back to.
 */
import {
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
} from "node:crypto"
import type { KeyObject } from "node:crypto"

import {
  boundTo,
  CIPHER,
  cipherKey,
  isLockKey,
  lockIdOf,
  TAG_BYTES,
  VERSION,
} from "./sealed"
import type { KeyInside, KeyPlace } from "./sealed"

export type { KeyInside, KeyPlace } from "./sealed"

/** The private half of the lock, as PEM or as base64 of it. Throws without a word of what it was given. */
export function readOpener(given: string): KeyObject {
  try {
    const key = createPrivateKey(
      given.includes("-----BEGIN")
        ? given.replaceAll("\\n", "\n")
        : Buffer.from(given, "base64").toString("utf8")
    )
    if (isLockKey(key)) return key
  } catch {
    // Node's own error can quote what it was given.
  }
  throw new Error("That is not the private half of the lock for Kalshi keys.")
}

/** Null when it does not open: another lock, another place, or changed since. The person then has to add the key again. */
export function openKey(
  opener: KeyObject,
  place: KeyPlace,
  sealed: string
): KeyInside | null {
  const [version, lockId, ...parts] = sealed.split(".")
  if (version !== VERSION || lockId !== lockIdOf(opener) || parts.length !== 4)
    return null
  const [ephemeral, iv, tag, locked] = parts.map((part) =>
    Buffer.from(part, "base64url")
  ) as [Buffer, Buffer, Buffer, Buffer]
  const bound = boundTo(place, lockId)
  try {
    const theirs = createPublicKey({
      key: ephemeral,
      ...{ format: "der", type: "spki" },
    })
    const cipher = createDecipheriv(
      CIPHER,
      cipherKey({ mine: opener, theirs }, theirs, bound),
      iv,
      { authTagLength: TAG_BYTES }
    )
    cipher.setAAD(bound)
    cipher.setAuthTag(tag)
    return JSON.parse(
      Buffer.concat([cipher.update(locked), cipher.final()]).toString("utf8")
    ) as KeyInside
  } catch {
    return null
  }
}
