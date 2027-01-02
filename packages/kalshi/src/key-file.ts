/**
 * Reads the key files that a person hands over: from Kalshi's own download, from `openssl`, or
 * pasted in parts. `parsePrivateKey` of `sign.ts` takes what an operator set up. This one says
 * to somebody who has never seen a key file what is wrong with theirs. Server only, and no
 * sentence here holds a part of what was given.
 */
import { createPrivateKey, createPublicKey } from "node:crypto"
import type { KeyObject, PublicKeyInput } from "node:crypto"

import { CredentialError, parsePrivateKey } from "./sign"

/** Kalshi's two kinds: https://docs.kalshi.com/getting_started/api_keys */
export type KeyType = "ed25519" | "rsa"

export const typeOfKey = (key: KeyObject): KeyType | null => {
  const type = key.asymmetricKeyType
  return type === "ed25519" || type === "rsa" ? type : null
}

/** Without a mark at the start, with `\n` for each end of a line and no space around a line. */
const tidy = (text: string): string =>
  text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .trim()

const PUBLIC = /-----BEGIN (?:RSA )?PUBLIC KEY-----|^ssh-(?:rsa|ed25519) /m
const PRIVATE = /-----BEGIN [A-Z ]*PRIVATE KEY-----/

const OTHER_TYPE =
  "This is another type of key. Kalshi takes only Ed25519 and RSA keys in a PEM file. Make a new key at Kalshi and use the file that it gives you."
const DAMAGED =
  "This private key is damaged, or a part of it is missing. Use the whole file as Kalshi gave it to you, from the BEGIN line to the END line."

const NO_KEY =
  "This is not a private key. Use the whole file that Kalshi gave you. Its first line says BEGIN and PRIVATE KEY."

/** The private key in the text. Throws a `CredentialError` with a sentence for the person. */
export function readPrivateKey(given: string): KeyObject {
  const text = tidy(given)
  if (text === "") throw new CredentialError("Add the private key.")
  if (PUBLIC.test(text) && !PRIVATE.test(text))
    throw new CredentialError(
      "This is the public key. Kalshi has that one already. ktrader needs the private key: its first line says PRIVATE KEY."
    )
  if (
    text.includes("BEGIN ENCRYPTED PRIVATE KEY") ||
    /^Proc-Type:.*ENCRYPTED/m.test(text)
  )
    throw new CredentialError(
      "This private key is protected by a passphrase, so ktrader cannot read it. Use the file without a passphrase, or make a new key at Kalshi."
    )
  if (/BEGIN (?:EC|DSA|OPENSSH|PGP)\b/.test(text))
    throw new CredentialError(OTHER_TYPE)
  // Whatever Node can read as another type is whole, and no use here.
  if (PRIVATE.test(text)) {
    const type = read(() => createPrivateKey(text))?.asymmetricKeyType
    if (type !== undefined && type !== "ed25519" && type !== "rsa")
      throw new CredentialError(OTHER_TYPE)
  }
  try {
    return parsePrivateKey(text)
  } catch (error) {
    if (!PRIVATE.test(text) && read(() => createPublicKey(spkiOf(text))))
      throw new CredentialError(
        "This is the public key without its first and last line. ktrader needs the private key."
      )
    if (error instanceof CredentialError)
      throw new CredentialError(text.includes("-----BEGIN") ? DAMAGED : NO_KEY)
    throw error
  }
}

/** The public key in the text. Throws a `CredentialError` with a sentence for the person. */
export function readPublicKey(given: string): KeyObject {
  const text = tidy(given)
  if (PRIVATE.test(text))
    throw new CredentialError(
      "This is a private key. The public key is the other file of the pair: its first line says PUBLIC KEY."
    )
  const key = read(() =>
    createPublicKey(text.includes("-----BEGIN") ? text : spkiOf(text))
  )
  if (!key)
    throw new CredentialError(
      "This public key cannot be read. Use the whole file, or leave this empty: ktrader works without it."
    )
  return key
}

/** Whether the two are halves of one pair. */
export const isPair = (privateKey: KeyObject, publicKey: KeyObject): boolean =>
  spki(createPublicKey(privateKey)).equals(spki(publicKey))

const spki = (key: KeyObject): Buffer =>
  key.export({ type: "spki", format: "der" })

const spkiOf = (body: string): PublicKeyInput => ({
  key: Buffer.from(body.replace(/\s+/g, ""), "base64"),
  format: "der",
  type: "spki",
})

/** Node's own error names what it could not read, so it goes no further. */
function read(work: () => KeyObject): KeyObject | null {
  try {
    return work()
  } catch {
    return null
  }
}

const KEY_ID = /^[A-Za-z0-9_-]{8,100}$/

/** The ID that Kalshi shows beside a key. Throws a `CredentialError` with a sentence for the person. */
export function readKeyId(given: string): string {
  const text = tidy(given).replace(/^(["'])(.*)\1$/, "$2")
  if (text === "") throw new CredentialError("Add the API key ID.")
  if (text.includes("-----BEGIN"))
    throw new CredentialError(
      "This is a key file and not the ID. The API key ID is the short text that Kalshi shows beside the key."
    )
  if (!KEY_ID.test(text))
    throw new CredentialError(
      "This is not a whole API key ID. It looks like 1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d."
    )
  return text
}

/** Enough of an ID for its owner to know it by: "1a2b…5c6d". */
export const shortKeyId = (keyId: string): string =>
  `${keyId.slice(0, 4)}…${keyId.slice(-4)}`
