/** Signs requests with an account's API key. Server only: a private key must never reach a browser bundle. */
import { constants, createPrivateKey, sign as signBytes } from "node:crypto"
import type { KeyObject } from "node:crypto"

/** What is signed when opening the socket, on every host. */
export const SOCKET_SIGN_PATH = "/trade-api/ws/v2"

export interface KalshiCredentials {
  keyId: string
  privateKey: KeyObject
}

/** The message never contains any part of the key. */
export class CredentialError extends Error {
  override readonly name = "CredentialError"
}

/**
 * Reads a private key the way people really paste one: the PEM file as it is,
 * with `\n` written out, in quotes, squeezed onto one line, base64 of the whole
 * file, or just the block between the BEGIN and END lines.
 */
export function parsePrivateKey(raw: string): KeyObject {
  let text = raw.trim().replace(/^(["'])([\s\S]*)\1$/, "$2")
  text = text.replaceAll("\\r", "").replaceAll("\\n", "\n").trim()
  if (text === "") throw new CredentialError("The private key is empty.")
  if (!text.includes("-----BEGIN")) {
    const decoded = Buffer.from(text, "base64").toString("utf8")
    if (decoded.includes("-----BEGIN")) text = decoded
  }

  const pem =
    /-----BEGIN ([A-Z ]*PRIVATE KEY)-----([\s\S]*?)-----END \1-----/.exec(text)
  const body = (pem?.[2] ?? text).replace(/\s+/g, "")
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
    throw new CredentialError(
      "The private key is not in the format Kalshi's key file uses. Paste the whole file."
    )
  }

  // Only the BEGIN line says which form the block has. Without one, both are tried.
  const read = (type: "pkcs1" | "pkcs8"): KeyObject | null => {
    try {
      const der = Buffer.from(body, "base64")
      return createPrivateKey({ key: der, format: "der", type })
    } catch {
      return null
    }
  }
  const isPkcs1 = pem?.[1] === "RSA PRIVATE KEY"
  const key = isPkcs1
    ? read("pkcs1")
    : (read("pkcs8") ?? (pem === null ? read("pkcs1") : null))
  if (key === null)
    throw new CredentialError(
      "The private key could not be read. Part of it may be missing."
    )
  if (key.asymmetricKeyType !== "ed25519" && key.asymmetricKeyType !== "rsa") {
    throw new CredentialError("Kalshi accepts only Ed25519 and RSA keys.")
  }
  return key
}

/** Reads a key pair from the environment. Null when neither variable is set. */
export function credentialsFrom(
  keyId: string | undefined,
  privateKey: string | undefined
): KalshiCredentials | null {
  const id = keyId?.trim().replace(/^(["'])(.*)\1$/, "$2") ?? ""
  const secret = privateKey?.trim() ?? ""
  if (id === "" && secret === "") return null
  if (id === "")
    throw new CredentialError(
      "The private key is set but the key ID is missing."
    )
  if (secret === "")
    throw new CredentialError(
      "The key ID is set but the private key is missing."
    )
  return { keyId: id, privateKey: parsePrivateKey(secret) }
}

/** Signs `timestamp + METHOD + path`. The query string is not part of what Kalshi signs. */
export function signRequest(
  privateKey: KeyObject,
  timestamp: number,
  method: string,
  path: string
): string {
  const message = Buffer.from(
    `${timestamp}${method.toUpperCase()}${path.split("?", 1)[0] ?? path}`,
    "utf8"
  )
  if (privateKey.asymmetricKeyType === "ed25519")
    return signBytes(null, message, privateKey).toString("base64")
  return signBytes("sha256", message, {
    key: privateKey,
    padding: constants.RSA_PKCS1_PSS_PADDING,
    saltLength: constants.RSA_PSS_SALTLEN_DIGEST,
  }).toString("base64")
}

/** Build these right before sending: Kalshi refuses a timestamp more than 30 seconds off. */
export function authHeaders(
  credentials: KalshiCredentials,
  method: string,
  path: string,
  now: number = Date.now()
): Record<string, string> {
  const timestamp = Math.trunc(now)
  return {
    "KALSHI-ACCESS-KEY": credentials.keyId,
    "KALSHI-ACCESS-TIMESTAMP": String(timestamp),
    "KALSHI-ACCESS-SIGNATURE": signRequest(
      credentials.privateKey,
      timestamp,
      method,
      path
    ),
  }
}
