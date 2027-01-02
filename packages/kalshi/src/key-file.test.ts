import { generateKeyPairSync } from "node:crypto"
import { describe, expect, it } from "vitest"

import {
  isPair,
  readKeyId,
  readPrivateKey,
  readPublicKey,
  shortKeyId,
  typeOfKey,
} from "./key-file"

// Made for this run alone. They open nothing.
const ed = generateKeyPairSync("ed25519")
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 })
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" })
const pem = { format: "pem", type: "pkcs8" } as const
const edPem = ed.privateKey.export(pem).toString()
const rsaPem = rsa.privateKey.export(pem).toString()
const rsaOld = rsa.privateKey
  .export({ format: "pem", type: "pkcs1" })
  .toString()
const edPublic = ed.publicKey.export({ format: "pem", type: "spki" }).toString()
const rsaPublic = rsa.publicKey
  .export({ format: "pem", type: "spki" })
  .toString()
const body = (text: string) => text.split("\n").slice(1, -2).join("")

describe("a private key", () => {
  const files = [
    ["Ed25519 in PKCS#8", edPem, "ed25519"],
    ["RSA in PKCS#8", rsaPem, "rsa"],
    ["RSA in PKCS#1", rsaOld, "rsa"],
  ] as const
  const copies: [string, (text: string) => string][] = [
    ["as it is", (text) => text],
    ["with the line ends of Windows", (text) => text.replaceAll("\n", "\r\n")],
    ["with the line ends of an old Mac", (text) => text.replaceAll("\n", "\r")],
    ["with a mark at the start", (text) => `\uFEFF${text}`],
    [
      "with spaces around its lines",
      (text) => `\n  \n${text.replaceAll("\n", " \t\n  ")}\n\n`,
    ],
    ["without its first and last line", body],
  ]
  for (const [name, text, type] of files)
    it.each(copies)(`${name} is read %s`, (_, copy) => {
      const key = readPrivateKey(copy(text))
      expect(typeOfKey(key)).toBe(type)
      expect(key.export(pem)).toBe(type === "rsa" ? rsaPem : edPem)
    })

  it.each([
    ["nothing at all", "  \n", "Add the private key."],
    ["the public key", edPublic, "This is the public key."],
    ["the public key of RSA", rsaPublic, "This is the public key."],
    ["the public key without its lines", body(rsaPublic), "the public key"],
    [
      "a key with a passphrase",
      rsa.privateKey
        .export({ ...pem, cipher: "aes-256-cbc", passphrase: "made up" })
        .toString(),
      "protected by a passphrase",
    ],
    [
      "an older key with a passphrase",
      rsaOld.replace("KEY-----\n", "KEY-----\nProc-Type: 4,ENCRYPTED\n\n"),
      "protected by a passphrase",
    ],
    [
      "another type in PKCS#8",
      ec.privateKey.export(pem).toString(),
      "another type of key",
    ],
    [
      "another type in its own form",
      ec.privateKey.export({ format: "pem", type: "sec1" }).toString(),
      "another type of key",
    ],
    [
      "a key for ssh",
      "-----BEGIN OPENSSH PRIVATE KEY-----\nb3Blbn\n-----END OPENSSH PRIVATE KEY-----",
      "another type of key",
    ],
    ["a key with a hole", rsaPem.replace(/\n.{64}\n/, "\n"), "damaged"],
    ["a key without its end", rsaPem.slice(0, 900), "damaged"],
    ["something else", "My shopping list: milk", "not a private key"],
  ])("says what is wrong with %s", (_, text, words) => {
    expect(() => readPrivateKey(text)).toThrow(words)
  })

  it("says nothing of what was given when it is no key", () => {
    for (const text of [rsaPem.slice(0, 900), body(rsaPem).slice(40), "secret"])
      try {
        readPrivateKey(text)
        expect.unreachable()
      } catch (error) {
        expect(String(error)).not.toContain(text.slice(-20))
        expect((error as Error).cause).toBeUndefined()
      }
  })
})

describe("a public key", () => {
  it.each([
    ["Ed25519", edPublic, ed.privateKey, rsa.privateKey],
    ["RSA", rsaPublic, rsa.privateKey, ed.privateKey],
    [
      "RSA in PKCS#1",
      rsa.publicKey.export({ format: "pem", type: "pkcs1" }).toString(),
      rsa.privateKey,
      generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey,
    ],
    ["the text alone", body(edPublic), ed.privateKey, rsa.privateKey],
  ])("is told to be half of the pair or not: %s", (_, text, mine, other) => {
    const key = readPublicKey(text.replaceAll("\n", "\r\n "))
    expect(isPair(mine, key)).toBe(true)
    expect(isPair(other, key)).toBe(false)
  })

  it("is not a private key, and not any text", () => {
    expect(() => readPublicKey(edPem)).toThrow("This is a private key.")
    expect(() => readPublicKey("hello")).toThrow("cannot be read")
  })
})

describe("a key ID", () => {
  const id = "1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d"
  it("is read without what is around it", () => {
    expect(readKeyId(` "${id}"\r\n`)).toBe(id)
    expect(shortKeyId(id)).toBe("1a2b…5c6d")
  })
  it.each([
    ["nothing", " ", "Add the API key ID."],
    ["a key file", edPem, "a key file and not the ID"],
    ["a part of one", "1a2b", "not a whole API key ID"],
    ["a sentence", "my key for ktrader", "not a whole API key ID"],
  ])("says what is wrong with %s", (_, text, words) => {
    expect(() => readKeyId(text)).toThrow(words)
  })
})
