import { generateKeyPairSync } from "node:crypto"
import { describe, expect, it } from "vitest"

import { openKey, readOpener } from "./open"
import { type KeyPlace, lockKey, readLock } from "./store"

// Made for this run alone. They open nothing.
const lock = generateKeyPairSync("x25519")
const other = generateKeyPairSync("x25519")
const { privateKey } = generateKeyPairSync("ed25519")
const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString()
const keyId = "1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d"

const anna: KeyPlace = { accountId: "anna", id: "one", exchange: "kalshi" }
const bert: KeyPlace = { ...anna, accountId: "bert" }
const key = { keyId, privateKey }

describe("a locked key", () => {
  it("opens for its own tenant with the other half of the lock", () => {
    const sealed = lockKey(lock.publicKey, anna, key)
    expect(openKey(lock.privateKey, anna, sealed)).toEqual({
      keyId,
      privateKey: pem,
    })
  })

  it("does not open in the row of another tenant", () => {
    const annas = lockKey(lock.publicKey, anna, key)
    const berts = lockKey(lock.publicKey, bert, key)
    expect(openKey(lock.privateKey, bert, annas)).toBeNull()
    expect(openKey(lock.privateKey, anna, berts)).toBeNull()
  })

  it("does not open in another connection or for another exchange", () => {
    const sealed = lockKey(lock.publicKey, anna, key)
    for (const place of [
      { ...anna, id: "two" },
      { ...anna, exchange: "kalshi_demo" as const },
      // Put together without care, these two would read like Anna's.
      { ...anna, accountId: 'anna","kalshi' },
    ])
      expect(openKey(lock.privateKey, place, sealed)).toBeNull()
  })

  it("does not open with another lock, nor once a part of it was changed", () => {
    const sealed = lockKey(lock.publicKey, anna, key)
    expect(openKey(other.privateKey, anna, sealed)).toBeNull()
    const parts = sealed.split(".")
    parts.forEach((part, at) => {
      const changed = [...parts]
      const middle = Math.floor(part.length / 2)
      changed[at] =
        part.slice(0, middle) +
        (part[middle] === "A" ? "B" : "A") +
        part.slice(middle + 1)
      expect(openKey(lock.privateKey, anna, changed.join("."))).toBeNull()
    })
    expect(openKey(lock.privateKey, anna, "")).toBeNull()
  })

  it("holds nothing that can be read, and is another text each time", () => {
    const sealed = lockKey(lock.publicKey, anna, key)
    const decoded = sealed
      .split(".")
      .map((part) => Buffer.from(part, "base64url").toString("latin1"))
      .join("")
    for (const text of [sealed, decoded]) {
      expect(text).not.toContain("PRIVATE KEY")
      expect(text).not.toContain(keyId)
      expect(text).not.toContain("anna")
    }
    expect(lockKey(lock.publicKey, anna, key)).not.toBe(sealed)
  })
})

describe("the two halves of the lock as settings", () => {
  const publicPem = lock.publicKey
    .export({ format: "pem", type: "spki" })
    .toString()
  const privatePem = lock.privateKey
    .export({ format: "pem", type: "pkcs8" })
    .toString()
  const coded = (text: string) => Buffer.from(text).toString("base64")
  const read = (given: string | undefined) =>
    readLock({ VAULT_PUBLIC_KEY: given })

  it("are read as the file, on one line, or as base64 of it", () => {
    for (const as of [
      (text: string) => text,
      (text: string) => text.replaceAll("\n", "\\n"),
      coded,
    ]) {
      const sealed = lockKey(read(as(publicPem)) ?? other.publicKey, anna, key)
      expect(openKey(readOpener(as(privatePem)), anna, sealed)?.keyId).toBe(
        keyId
      )
    }
  })

  it("lock nothing while the public half is not there", () => {
    for (const given of [undefined, " ", "nonsense", coded("nonsense")])
      expect(read(given)).toBeNull()
  })

  it("never take the private half into the web app, and no other kind of key", () => {
    expect(read(privatePem)).toBeNull()
    expect(read(coded(privatePem))).toBeNull()
    expect(
      read(
        generateKeyPairSync("ed25519")
          .publicKey.export({ format: "pem", type: "spki" })
          .toString()
      )
    ).toBeNull()
  })

  it("say nothing of what they were given when it does not fit", () => {
    for (const given of [pem, publicPem, "a-made-up-secret"])
      try {
        readOpener(given)
        expect.unreachable()
      } catch (error) {
        expect(String(error)).toBe(
          "Error: That is not the private half of the lock for Kalshi keys."
        )
        expect((error as Error).cause).toBeUndefined()
      }
  })
})
