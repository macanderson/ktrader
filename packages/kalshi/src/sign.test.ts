import { constants, generateKeyPairSync, verify } from "node:crypto"
import type { KeyObject } from "node:crypto"
import { describe, expect, it } from "vitest"

import {
  authHeaders,
  CredentialError,
  credentialsFrom,
  parsePrivateKey,
  signRequest,
  SOCKET_SIGN_PATH,
} from "./sign"

const ed = generateKeyPairSync("ed25519")
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 })
const edPem = ed.privateKey.export({ format: "pem", type: "pkcs8" }).toString()

function verifies(
  publicKey: KeyObject,
  message: string,
  signature: string
): boolean {
  const bytes = Buffer.from(signature, "base64")
  if (publicKey.asymmetricKeyType === "ed25519")
    return verify(null, Buffer.from(message), publicKey, bytes)
  const options = {
    key: publicKey,
    padding: constants.RSA_PKCS1_PSS_PADDING,
    saltLength: 32,
  }
  return verify("sha256", Buffer.from(message), options, bytes)
}

describe("parsePrivateKey", () => {
  const body = edPem.split("\n").slice(1, -2).join("")
  it.each([
    ["the file as it is", edPem],
    ["Windows line endings", edPem.replaceAll("\n", "\r\n")],
    ["written-out line breaks", edPem.replaceAll("\n", "\\n")],
    ["quotes around it", `"${edPem.replaceAll("\n", "\\n")}"`],
    ["squeezed onto one line with spaces", edPem.replaceAll("\n", " ")],
    ["squeezed onto one line without spaces", edPem.replaceAll("\n", "")],
    ["base64 of the whole file", Buffer.from(edPem).toString("base64")],
    ["only the block in the middle", body],
    ["spaces and blank lines around it", `\n\n  ${edPem}\n `],
  ])("reads an Ed25519 key given as %s", (_, text) => {
    const signature = signRequest(parsePrivateKey(text), 1, "GET", "/x")
    expect(verifies(ed.publicKey, "1GET/x", signature)).toBe(true)
  })

  it.each(["pkcs1", "pkcs8"] as const)(
    "reads an RSA key in %s form, also only the block in the middle",
    (type) => {
      const pem = rsa.privateKey.export({ format: "pem", type }).toString()
      const block = pem.trim().split("\n").slice(1, -1).join("\n")
      for (const text of [pem, block]) {
        const signature = signRequest(parsePrivateKey(text), 1, "GET", "/x")
        expect(verifies(rsa.publicKey, "1GET/x", signature)).toBe(true)
      }
    }
  )

  it.each([
    ["nothing", "  "],
    ["a sentence", "my key is in the other file!"],
    ["half a key", edPem.slice(0, 70)],
    [
      "a public key",
      ed.publicKey.export({ format: "pem", type: "spki" }).toString(),
    ],
    [
      "another kind of key",
      generateKeyPairSync("x25519")
        .privateKey.export({ format: "pem", type: "pkcs8" })
        .toString(),
    ],
  ])("refuses %s without repeating it", (_, text) => {
    let message = ""
    try {
      parsePrivateKey(text)
    } catch (error) {
      expect(error).toBeInstanceOf(CredentialError)
      message = String(error)
    }
    expect(message).not.toBe("")
    for (const word of text.split(/\s+/).filter((part) => part.length > 12))
      expect(message).not.toContain(word)
  })
})

describe("credentialsFrom", () => {
  it("is null when nothing is set and clear about what is missing", () => {
    expect(credentialsFrom(undefined, undefined)).toBeNull()
    expect(credentialsFrom(" ", "")).toBeNull()
    expect(() => credentialsFrom("id", undefined)).toThrow(
      /private key is missing/
    )
    expect(() => credentialsFrom(undefined, edPem)).toThrow(/key ID is missing/)
    expect(credentialsFrom(' "abc" ', edPem)?.keyId).toBe("abc")
  })
})

describe("signing", () => {
  it("signs exactly what Kalshi documents, without the query string", () => {
    const signature = signRequest(
      ed.privateKey,
      1_703_123_456_789,
      "get",
      "/trade-api/v2/portfolio/orders?limit=5"
    )
    expect(
      verifies(
        ed.publicKey,
        "1703123456789GET/trade-api/v2/portfolio/orders",
        signature
      )
    ).toBe(true)
  })

  it("builds the three headers for the socket", () => {
    const headers = authHeaders(
      { keyId: "abc", privateKey: ed.privateKey },
      "GET",
      SOCKET_SIGN_PATH,
      1_703_123_456_789.7
    )
    expect(headers["KALSHI-ACCESS-KEY"]).toBe("abc")
    expect(headers["KALSHI-ACCESS-TIMESTAMP"]).toBe("1703123456789")
    expect(
      verifies(
        ed.publicKey,
        "1703123456789GET/trade-api/ws/v2",
        headers["KALSHI-ACCESS-SIGNATURE"] ?? ""
      )
    ).toBe(true)
  })
})
