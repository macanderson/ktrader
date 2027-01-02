import { generateKeyPairSync } from "node:crypto"
import { describe, expect, it } from "vitest"

import { readConfig } from "./config"

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
})
const KEY = { KALSHI_API_KEY_ID: "a-key", KALSHI_PRIVATE_KEY: privateKey }

describe("the settings", () => {
  it("need a key and nothing else", () => {
    expect(readConfig(KEY).limits).toEqual({ books: 12_000, guesses: 2_000 })
    expect(() => readConfig({})).toThrow("KALSHI_API_KEY_ID")
  })

  it("say what is wrong with a number", () => {
    expect(() => readConfig({ ...KEY, GAP_SCAN_BOOKS: "many" })).toThrow(
      'GAP_SCAN_BOOKS is "many". Set it to a whole number from 0 to 100000'
    )
  })
})
