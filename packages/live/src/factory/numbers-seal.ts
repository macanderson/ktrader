/**
 * Locks the numbers of a reading, so that the ledger can hold them where every session can read it.
 * Whoever has the public key can lock, and only the private key opens. That key lies where the witness
 * runs and nowhere else: a key that authors could reach would give them the days that were held back.
 */
import {
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
} from "node:crypto"
import { gunzipSync, gzipSync } from "node:zlib"

/** All but the checksum is base64. */
export interface Sealed {
  sealed: 1
  key: string
  iv: string
  tag: string
  body: string
}

const PAD = 1 << 16

/** @param publicKey PEM of an RSA key of 3072 bits or more. */
export function sealNumbers(numbers: unknown, publicKey: string): Sealed {
  const lock = createPublicKey(publicKey)
  if (
    lock.asymmetricKeyType !== "rsa" ||
    (lock.asymmetricKeyDetails?.modulusLength ?? 0) < 3_072
  )
    throw new Error(
      "The numbers are locked with an RSA key of 3072 bits or more."
    )
  const plain = gzipSync(JSON.stringify(numbers))
  // Filled up to whole steps: the length of what a program did is a number too.
  const filled = Buffer.alloc(Math.ceil((plain.length + 4) / PAD) * PAD)
  filled.writeUInt32BE(plain.length)
  plain.copy(filled, 4)
  const [secret, iv] = [randomBytes(32), randomBytes(12)]
  const cipher = createCipheriv("aes-256-gcm", secret, iv)
  const body = Buffer.concat([cipher.update(filled), cipher.final()])
  return {
    sealed: 1,
    key: publicEncrypt({ key: lock, oaepHash: "sha256" }, secret).toString(
      "base64"
    ),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    body: body.toString("base64"),
  }
}

export function openNumbers(
  { key, iv, tag, body }: Sealed,
  privateKey: string
): unknown {
  const bytes = (text: string): Buffer => Buffer.from(text, "base64")
  const secret = privateDecrypt(
    { key: privateKey, oaepHash: "sha256" },
    bytes(key)
  )
  const open = createDecipheriv("aes-256-gcm", secret, bytes(iv))
  open.setAuthTag(bytes(tag))
  const filled = Buffer.concat([open.update(bytes(body)), open.final()])
  const plain = filled.subarray(4, 4 + filled.readUInt32BE())
  return JSON.parse(gunzipSync(plain).toString("utf8"))
}
